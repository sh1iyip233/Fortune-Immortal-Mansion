"use strict";
/*
 * Request handlers. Each handler receives a connection context and the decoded
 * request body, and returns an array of { name, obj } responses.
 *
 * The login handshake is implemented explicitly; every other CS* request is
 * answered with the matching SC* message (empty payload) when a counterpart
 * exists, so client request callbacks resolve instead of timing out.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const paths = require("./paths");
const proto = require("./proto");
const store = require("./store");
const accounts = require("./accounts");
const DAILY_TASK_IDS = store.DAILY_TASK_IDS;
const config = require("./config");
const battleStage = require("./battle_stage");
const OFFLINE_LIMIT_MS = battleStage.OFFLINE_LIMIT_MS;
const chat = require("./chat");
const world = require("./world_state");
const buildQueue = require("./build_queue");
const progressTrack = require("./progress_track");
const vip = require("./vip_common");

// 限时运营小游戏与灵池祝福子系统；在文件底部 require 后挂载，供活动信息
// 构建器 / 通用领奖入口在运行时通过闭包调用。
let activityMinigames = null;

// 8 zero bytes, base64. The client DH-exchange step accepts this (secret 0);
// BufferXOR in this client build uses fixed constants regardless.
const NONCE = Buffer.alloc(8).toString("base64");

function getSession(ctx) {
  return (ctx && (ctx.session || (ctx.ws && ctx.ws.session))) || null;
}

function clearSessionSaveBinding(session) {
  if (!session) return;
  session.saveKey = null;
  session.serverId = null;
  session.roleId = null;
  session.reLoginToken = null;
}

function serverOpenTimeMs(s) {
  const created = Number(s && s.createdAt);
  if (Number.isFinite(created) && created > 0) return Math.floor(created);
  return Date.now();
}

function serverOpenTimeForUser(userId, serverId) {
  const sid = Number(serverId) || 1;
  const uid = Number(userId) || 0;
  if (uid > 0) {
    try {
      const existing = store.peekSave("u_" + uid + "_s_" + sid);
      if (existing) return serverOpenTimeMs(existing);
    } catch (e) {}
  }
  return Date.now();
}

function serverInfoById(serverId, createdAtMs) {
  const sid = Number(serverId) || 1;
  const ms = Number(createdAtMs) || Date.now();
  return {
    ServerId: sid,
    CreateTime: ms,
    PlayerCount: 1,
    ServerGroupName: (store.SERVER_NAMES && store.SERVER_NAMES[sid]) || "单机服",
    IsNew: true,
    IncludeOrgServerIdList: [sid],
    SeasonOpenTime: ms
  };
}

function kvStorageStruct(entry, key, fallbackTime) {
  if (entry && typeof entry === "object") {
    return {
      Key: String(key),
      Value: String(entry.value == null ? "" : entry.value),
      LastUpdateTime: Number(entry.time) || Number(fallbackTime) || 0
    };
  }
  return {
    Key: String(key),
    Value: String(entry == null ? "" : entry),
    LastUpdateTime: Number(fallbackTime) || 0
  };
}

function kvStorageList(s, keysFilter) {
  if (!s.kvStorage || typeof s.kvStorage !== "object") s.kvStorage = {};
  const keys = Array.isArray(keysFilter) && keysFilter.length
    ? keysFilter.map(String)
    : Object.keys(s.kvStorage);
  const out = [];
  keys.forEach(function (k) {
    if (!Object.prototype.hasOwnProperty.call(s.kvStorage, k)) return;
    const e = s.kvStorage[k];
    out.push(kvStorageStruct(e, k, e && e.time));
  });
  return out;
}


function loginRole(p, lastLogin) {
  return {
    RoleId: p.roleId,
    ServerId: p.serverId,
    LastLoginTime: lastLogin,
    ServerGroupName: "单机服",
    Name: p.name,
    Icon: "",
    Combot: p.combot,
    OriginServerId: p.serverId,
    Level: p.level
  };
}

function roleInfo(p, s) {
  const out = {
    Name: p.name,
    HeadUrl: "",
    RealmQuestMask: 0,
    PassStage: 0,
    ProfessionId: p.professionId,
    Sex: p.sex,
    IsChangeNameForbid: false,
    SetSexCount: 0,
    UnlockedQueueFairyPos: [],
    OrgServerId: p.serverId
  };
  const vf = s ? vip.roleVipFields(s) : { VipSignCount: 0, VipSignTime: 0, VipEndTime: 0 };
  out.VipSignCount = vf.VipSignCount;
  out.VipSignTime = vf.VipSignTime;
  out.VipEndTime = vf.VipEndTime;
  return out;
}

function itemListObj(s) {
  return Object.keys(s.items)
    .map(function (k) { return { ItemId: Number(k), Count: Number(s.items[k]) }; })
    .filter(function (it) { return it.Count > 0; });
}

function syncBuildingModules(b) {
  if (!b) return;
  const sys = config.buildingSystem(b.id);
  const type = sys ? Number(sys.type) || 0 : 0;
  const level = Number(b.level) || 1;
  if (!type) return;
  const row = config.buildingLevelUp(type, level);
  if (!row || !Array.isArray(row.module)) return;
  if (!b.modules || typeof b.modules !== "object") b.modules = {};
  for (let i = 0; i + 1 < row.module.length; i += 2) {
    const moduleType = Number(row.module[i]);
    const moduleLevel = Number(row.module[i + 1]);
    if (moduleType > 0 && moduleLevel > 0) {
      const key = String(moduleType);
      if ((Number(b.modules[key]) || 0) < moduleLevel) b.modules[key] = moduleLevel;
    }
  }
}

function syncAllBuildingModules(s) {
  if (!s || !Array.isArray(s.buildings)) return;
  s.buildings.forEach(syncBuildingModules);
}

let _discipleAttrCache = null;
let _discipleBuildingCache = null;
function apprenticeProduceStat(ap, buildingId) {
  if (!ap) return 0;
  let stat = Number(ap.produce) || 0;
  if (!_discipleAttrCache) {
    _discipleAttrCache = new Map();
    (Array.isArray(config.rawTable("disciple_tbdiscipleattr")) ? config.rawTable("disciple_tbdiscipleattr") : []).forEach(function (r) {
      _discipleAttrCache.set(Number(r.id), r);
    });
  }
  if (!_discipleBuildingCache) {
    _discipleBuildingCache = new Map();
    (Array.isArray(config.rawTable("disciple_tbdisciplebuilding")) ? config.rawTable("disciple_tbdisciplebuilding") : []).forEach(function (r) {
      _discipleBuildingCache.set(Number(r.id), r);
    });
  }
  const row = _discipleBuildingCache.get(Number(buildingId));
  const required = (row && Array.isArray(row.attr_Require)) ? row.attr_Require.map(Number) : [];
  if (required.length && Array.isArray(ap.attrs)) {
    ap.attrs.forEach(function (attrId) {
      const ar = _discipleAttrCache.get(Number(attrId));
      if (ar && required.indexOf(Number(ar.attr_id)) >= 0) stat += Number(ar.attr_value) || 0;
    });
  }
  return stat;
}

function buildingInfoObj(s) {
  const now = Date.now();
  if (s) ensurePeakBuildings(s, now);
  const club = (s && Array.isArray(s.buildings)) ? s.buildings.find(function (b) { return Number(b.id) === 1001; }) : null;
  const clubExpired = !!(club && Number(club.upgradeEnd) > 0 && Number(club.upgradeEnd) <= now);
  return {
    Buildings: s.buildings.map(function (b) {
      const lv = (b.level === undefined || b.level === null) ? 1 : (Number(b.level) || 0);
      // Preview of what the next manual collect pays, using the same formula as
      // CSBuildingCollectV2 so the panel and the payout can never disagree.
      const elapsed = Math.max(0, now - (Number(b.lastCollect) || now));
      const factor = Math.max(0, Math.min(96, Math.floor(elapsed / 300000)));
      const sys = config.buildingSystem(b.id);
      const proId = Number(sys && sys.pro_id) || 0;
      const perCycle = 50 * lv;
      const apprenticeProductions = [];
      if (proId > 0 && Array.isArray(b.apprentices) && b.apprentices.length) {
        const allAp = (s.apprentices || []).concat(s.buildingApprentices || []);
        const producers = [];
        (b.apprentices || []).forEach(function (id, slotIndex) {
          const ap = allAp.find(function (a) { return Number(a.id) === Number(id); });
          if (!ap) return;
          const p = apprenticeProduceStat(ap, b.id);
          if (p > 0) producers.push({ stat: p, slotIndex: slotIndex });
        });
        const sumP = producers.reduce(function (a, x) { return a + x.stat; }, 0);
        if (sumP > 0) {
          const cycleStart = Number(b.lastCollect) || now;
          producers.forEach(function (pr) {
            const cnt = Math.max(1, Math.round(perCycle * pr.stat / sumP));
            apprenticeProductions.push({
              SlotIndex: pr.slotIndex,
              ProduceCount: cnt,
              IntervalTime: 300000,
              CycleStartTime: cycleStart,
              ItemId: proId
            });
          });
        }
      }
      return {
        Id: b.id,
        Level: lv,
        // Stationed fairies / disciples must round-trip or the assignment looks
        // applied and then disappears on the next SCBuildingInfoV2 refresh.
        Fairys: (b.fairys || []).map(Number),
        Apprentice: (b.apprentices || []).map(Number),
        UpgradeEndTime: b.upgradeEnd || 0,
        LastCollectTime: b.lastCollect || 0,
        Items: [],
        ClickItems: [],
        IdleItems: [],
        LastAutoClickTime: b.lastAutoClick || 0,
        IdleIntervalTime: 0,
        Attrs: {},
        Helped: 0,
        ModuleLevel: normalizeModuleLevel(b.modules),
        ApprenticeProductions: apprenticeProductions
      };
    }),
    PassedMap: [],
    ChangedBuildings: [],
    IsNeedExpand: clubExpired,
    Reason: 0,
    RewardedMap: []
  };
}

function normalizeModuleLevel(mod) {
  const out = {};
  if (!mod || typeof mod !== "object") return out;
  Object.keys(mod).forEach(function (k) {
    const mKey = Number(k);
    const lv = Number(mod[k]);
    if (mKey > 0 && lv > 0) out[String(mKey)] = lv;
  });
  return out;
}

function buildingRow(s, id) {
  if (!s || !Array.isArray(s.buildings)) return null;
  for (let i = 0; i < s.buildings.length; i++) {
    if (Number(s.buildings[i].id) === Number(id)) return s.buildings[i];
  }
  return null;
}

function buildingLevel(s, id) {
  const b = buildingRow(s, id);
  return b ? (Number(b.level) || 0) : 0;
}

// Mirrors PlayerData.GetLingyuPriceByMilliseconds (quickCost/quickTime + min free time).
function lingyuPriceForMs(ms) {
  const msLeft = Number(ms) || 0;
  if (msLeft <= 0) return 0;
  const rows = config.table("constant_tbconstant");
  const row = Array.isArray(rows) ? rows[0] : rows;
  const quickCost = Number(row && row.quick_cost) || 1;
  const quickTime = Number(row && row.quick_time) || 30000;
  const minFree = Number(row && (row.min_free_upSpeedLv_time !== undefined
    ? row.min_free_upSpeedLv_time
    : row.min_freeUpSpeedLvTime)) || 0;
  if (msLeft <= minFree) return 0;
  const price = (msLeft + quickTime - minFree) / quickTime * quickCost;
  return Math.max(0, Math.floor(price));
}

// Speed-up items (1015 = 1 minute, 1016 = 5 minutes ...) from TbConstant.speedup_map_id_time.
function speedupItemDurationMs(itemId) {
  const rows = config.table("constant_tbconstant");
  const row = Array.isArray(rows) ? rows[0] : rows;
  const map = row && (row.speedup_map_id_time || row.speedupMapIdTime);
  if (Array.isArray(map)) {
    for (let i = 0; i < map.length; i++) {
      if (Array.isArray(map[i]) && Number(map[i][0]) === Number(itemId)) return Number(map[i][1]) || 0;
    }
  }
  return 0;
}

// The client computes building timers from its synced ServerTime snapshot,
// which can run a few hundred ms ahead of the server wall clock. Allow a
// small grace window when finalizing an upgrade so an early finish click
// still completes instead of returning a silent no-op that wedges the client.
const BUILDING_FINISH_GRACE_MS = 1000;

// Applies a pending/finished upgrade to b (level+1, modules, level_up_reward).
// Returns { changed, oldLevel, newLevel, items }.
function completeBuildingUpgrade(s, b) {
  const out = { changed: false, oldLevel: 0, newLevel: 0, items: [] };
  if (!s || !b) return out;
  const sys = config.buildingSystem(b.id);
  const type = sys ? Number(sys.type) || 0 : 0;
  const oldLv = Number(b.level) || 0;
  out.oldLevel = oldLv;
  out.newLevel = oldLv;
  if (oldLv >= config.roleRealmMax()) {
    b.upgradeEnd = 0;
    return out;
  }
  const row = type ? config.buildingLevelUp(type, oldLv) : null;
  b.level = oldLv + 1;
  b.upgradeEnd = 0;
  out.changed = true;
  out.newLevel = b.level;
  syncBuildingModules(b);
  if (row && Array.isArray(row.level_up_reward) && row.level_up_reward.length) {
    config.pairsToItems(row.level_up_reward).forEach(function (it) {
      addItem(s, it.ItemId, it.ItemNum);
      out.items.push(it);
      if (Number(it.ItemId) === 173) out.prestigeDelta = (Number(out.prestigeDelta) || 0) + Number(it.ItemNum || 0);
    });
  }
  return out;
}

// Extra pushes after a building reaches a new level (activity/event/candidates).
function pushBuildingCompletionSideEffects(s, out, id, oldLevel, newLevel) {
  if (!s || !Array.isArray(out)) return;
  const now = Date.now();
  if (s.prestige) {
    out.push({ name: "SCPrestigeQueryInfoResp", obj: prestigeQueryObj(s) });
  }
  if (!store.sandboxMode() && Number(id) === 1001 && oldLevel < 5 && newLevel >= 5) {
    const gp = s.kvStorage && s.kvStorage["GuidePoint_0"] ? String(s.kvStorage["GuidePoint_0"].value) : "";
    if (gp === "1") {
      out.push({ name: "SCNotifyAllActivityInfo", obj: { Infos: activityInfosObj(s, 0) } });
    }
  }
  if (Number(id) === 1001) {
    out.push({ name: "SCNotifyCommonEventResp", obj: { EventStatus: commonEventStatusList(s) } });
  }
  if (Number(id) === 8001) {
    // First completion grants the initial batch immediately; later triggers
    // only respect the cooldown/refresh schedule instead of refilling.
    const recruit = syncRecruitCandidates(s, now);
    if (recruit.changed) store.save();
    if (recruit.added.length) {
      out.push({
        name: "SCApprenticeUpdate",
        obj: {
          Apprentices: [],
          Removed: [],
          RemovedBuildingApprentice: [],
          BuildingApprentices: recruit.added.map(apprenticeObj),
          BuildingLastCreateTime: recruitDeadlineForOutput(s)
        }
      });
    }
    out.push({ name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) });
  }
}

// ---------------------------------------------------------------------------
// Top HUD synchronisation helpers (resources / combat power / buildings)
// ---------------------------------------------------------------------------

// BUILD_REFRESH_REASON in the client GameEnum: LEVELUP = 0, ONSHOW = 1.
const BUILDING_REFRESH_REASON_LEVELUP = 0;
const BUILDING_REFRESH_REASON_ONSHOW = 1;

function normalizeItemCount(value) {
  const n = Math.floor(Number(value) || 0);
  return n > 0 ? n : 0;
}

// Normalised snapshot of s.items ({ [itemId]: positiveCount }) used to compute
// SCItemChangeResp deltas around a handler invocation.
function itemCountsSnapshot(s) {
  const out = {};
  const items = (s && s.items && typeof s.items === "object") ? s.items : {};
  Object.keys(items).forEach(function (k) {
    const id = Number(k);
    const n = normalizeItemCount(items[k]);
    if (id > 0 && n > 0) out[String(id)] = n;
  });
  return out;
}

// Returns ItemDeltaStruct[] ({ ItemId, Delta, Finial }) for every item whose
// count actually changed. Entries consumed down to 0 emit Delta = -old and
// Finial = 0; unchanged items are omitted (Delta === 0 must never be sent
// because the client only emits ITEM.CHANGE for non-zero deltas).
function diffItemCounts(before, after) {
  const ids = {};
  Object.keys(before || {}).forEach(function (k) {
    const id = Number(k);
    if (id > 0) ids[String(id)] = true;
  });
  Object.keys(after || {}).forEach(function (k) {
    const id = Number(k);
    if (id > 0) ids[String(id)] = true;
  });
  const out = [];
  Object.keys(ids).map(Number).sort(function (a, b) { return a - b; }).forEach(function (id) {
    const oldV = normalizeItemCount(before && (before[String(id)] !== undefined ? before[String(id)] : before[id]));
    const newV = normalizeItemCount(after && (after[String(id)] !== undefined ? after[String(id)] : after[id]));
    const delta = newV - oldV;
    if (delta !== 0) out.push({ ItemId: id, Delta: delta, Finial: newV });
  });
  return out;
}

function itemChangeFrame(roleId, deltaList) {
  return {
    name: "SCItemChangeResp",
    obj: { RoleId: Number(roleId) || 0, DeltaList: Array.isArray(deltaList) ? deltaList : [] }
  };
}

function combatMapKey(map) {
  const m = map && typeof map === "object" ? map : {};
  return Object.keys(m).map(Number).sort(function (a, b) { return a - b; }).map(function (k) {
    return k + ":" + Number(m[k] || 0);
  }).join(",");
}

// Snapshot of everything the top HUD reads (resources + combat breakdown).
function hudSnapshot(s) {
  const combat = roleCombatMap(s);
  return {
    items: itemCountsSnapshot(s),
    combat: combat,
    combatKey: combatMapKey(combat)
  };
}

// Frames describing a resource / combat change for an arbitrary state (used by
// cross-player pushes and tick()).
function hudDiffFrames(s, before) {
  const frames = [];
  if (!s || !before) return frames;
  const deltas = diffItemCounts(before.items, itemCountsSnapshot(s));
  if (deltas.length) frames.push(itemChangeFrame(s.player && s.player.roleId, deltas));
  const afterCombat = roleCombatMap(s);
  if (combatMapKey(afterCombat) !== before.combatKey) {
    frames.push({ name: "SCRoleCombatResp", obj: { CombatDic: afterCombat } });
  }
  return frames;
}

// Client LobbyTop refreshes the disciple counter / red dot on REFRESH only for
// FolkHouse; SCBuildingChangeApprenticeV2{BuildingIds} emits APPRENTICE_UPDATE
// which makes LobbyTop.RefreshDisciple run for any building with disciple
// slots (SpiritClub / production buildings).
function buildingNeedsDiscipleRefreshFrame(id) {
  const sys = config.buildingSystem(id);
  if (!sys) return false;
  const type = Number(sys.type) || 0;
  if (type === 2) return false; // FolkHouse already refreshes on SCBuildingRefreshV2(LEVELUP)
  return (Number(sys.dizi_num) || 0) > 0;
}

// Collects buildings whose level/upgradeEnd changed compared with beforeMap.
function buildingSnapshotMap(s) {
  const map = {};
  (s && Array.isArray(s.buildings) ? s.buildings : []).forEach(function (b) {
    if (!b) return;
    const id = Number(b.id) || 0;
    if (!(id > 0)) return;
    map[String(id)] = { end: Number(b.upgradeEnd) || 0, level: Number(b.level) || 0 };
  });
  return map;
}

// Settles every building whose upgrade timer has expired: applies the level up,
// grants level_up_reward items and persists. Returns [{ id, oldLevel, newLevel,
// items }] for buildings that actually completed.
function settleExpiredBuildings(s, now) {
  const ts = Number(now) || Date.now();
  const completed = [];
  if (!s || !Array.isArray(s.buildings)) return completed;
  s.buildings.forEach(function (b) {
    if (!b) return;
    const end = Number(b.upgradeEnd) || 0;
    if (!(end > 0) || end > ts) return;
    const res = completeBuildingUpgrade(s, b);
    if (res && res.changed) {
      completed.push({ id: Number(b.id), oldLevel: res.oldLevel, newLevel: res.newLevel, items: res.items || [] });
    } else if (Number(b.upgradeEnd) !== 0) {
      // Max-level guard inside completeBuildingUpgrade leaves upgradeEnd at 0.
      b.upgradeEnd = 0;
    }
  });
  if (completed.length) {
    try { evaluateTasks(s); } catch (e) {}
    store.save();
  }
  return completed;
}

// SCBuildingRefreshV2(LEVELUP) (+ optional side effects) for settled buildings.
// Caller must have pushed SCBuildingInfoV2 BEFORE these frames when needed.
function settleBuildingRefreshFrames(s, completed, withSideEffects) {
  const frames = [];
  if (!completed || !completed.length) return frames;
  completed.forEach(function (c) {
    const id = Number(c.id) || 0;
    if (!(id > 0)) return;
    frames.push({ name: "SCBuildingRefreshV2", obj: { Id: id, Reason: BUILDING_REFRESH_REASON_LEVELUP } });
    if (buildingNeedsDiscipleRefreshFrame(id)) {
      frames.push({ name: "SCBuildingChangeApprenticeV2", obj: { BuildingIds: [id] } });
    }
    if (withSideEffects) pushBuildingCompletionSideEffects(s, frames, id, c.oldLevel, c.newLevel);
  });
  return frames;
}

// Full settlement push bundle: SCBuildingInfoV2 first, then REFRESH(LEVELUP).
function settleBuildingFrames(s, completed, withSideEffects) {
  if (!completed || !completed.length) return [];
  return [{ name: "SCBuildingInfoV2", obj: buildingInfoObj(s) }]
    .concat(settleBuildingRefreshFrames(s, completed, withSideEffects));
}

// Frames for an external speed-up (item / guild aid / couple aid): SCBuildingInfoV2
// first when any timer changed, then per-building SpeedUpV2 + completion frames.
function buildingChangeFrames(s, beforeMap, completed, withSpeedUpFrame) {
  const frames = [];
  const completedIds = new Set((completed || []).map(function (c) { return Number(c.id); }));
  const touched = [];
  (s && Array.isArray(s.buildings) ? s.buildings : []).forEach(function (b) {
    if (!b) return;
    const id = Number(b.id) || 0;
    if (!(id > 0)) return;
    const before = beforeMap && beforeMap[String(id)] ? beforeMap[String(id)] : { end: 0, level: Number(b.level) || 0 };
    const end = Number(b.upgradeEnd) || 0;
    const level = Number(b.level) || 0;
    const didComplete = completedIds.has(id) || level !== Number(before.level);
    if (end === Number(before.end) && !didComplete) return;
    touched.push({
      id: id,
      didComplete: didComplete,
      oldLevel: Number(before.level) || 0,
      newLevel: level
    });
  });
  if (!touched.length) return frames;
  frames.push({ name: "SCBuildingInfoV2", obj: buildingInfoObj(s) });
  touched.forEach(function (t) {
    if (withSpeedUpFrame !== false) {
      frames.push({ name: "SCBuildingSpeedUpV2", obj: { Id: t.id, LeftItems: [] } });
    }
    if (t.didComplete) {
      frames.push({ name: "SCBuildingLevelUpV2", obj: { Id: t.id } });
      frames.push({ name: "SCBuildingRefreshV2", obj: { Id: t.id, Reason: BUILDING_REFRESH_REASON_LEVELUP } });
      if (buildingNeedsDiscipleRefreshFrame(t.id)) {
        frames.push({ name: "SCBuildingChangeApprenticeV2", obj: { BuildingIds: [t.id] } });
      }
      if (withSpeedUpFrame !== false) {
        pushBuildingCompletionSideEffects(s, frames, t.id, t.oldLevel, t.newLevel);
      }
    }
  });
  return frames;
}

// ---- 聚灵阵境界奖励 (TbBuildingV2Jingjie.jingjie_reward) ----
function jingJieRows() {
  try {
    const rows = config.rawTable("buildingv2_tbbuildingv2jingjie");
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    return [];
  }
}

function jingJieRewardedLevels(s) {
  const seen = {};
  const out = [];
  (Array.isArray(s && s.buildingJingJieRewarded) ? s.buildingJingJieRewarded : []).forEach(function (v) {
    const n = Number(v) || 0;
    if (n > 0 && !seen[String(n)]) { seen[String(n)] = true; out.push(n); }
  });
  out.sort(function (a, b) { return a - b; });
  return out;
}

function jingJieNotifyFrame(s) {
  return {
    name: "SCNotifyBuildingJingJieRewardResp",
    obj: { BuildingLevels: jingJieRewardedLevels(s) }
  };
}

// ---- auto-converted disciples capture (request-scoped) ----
// addItem() -> tryAutoConvertItem() can create owned disciples as a side effect
// of granting items. The capture records those new disciples so handle() can
// emit SCApprenticeUpdate at request exit without threading frames through every
// reward helper.
let activeAutoConvertCapture = null;

function noteAutoConvertedDisciple(s, disciple) {
  if (!activeAutoConvertCapture || !disciple) return;
  if (activeAutoConvertCapture.state !== s) return;
  activeAutoConvertCapture.autoApprentices.push(disciple);
}

function autoApprenticeUpdateFrame(s, added) {
  const list = Array.isArray(added) ? added : [];
  return {
    name: "SCApprenticeUpdate",
    obj: {
      Apprentices: list.map(function (a) { return apprenticeObj(a); }),
      Removed: [],
      BuildingLastCreateTime: recruitDeadlineForOutput(s),
      BuildingApprentices: [],
      RemovedBuildingApprentice: [],
      RebirthApprentices: [],
      RumoApprentices: [],
      RadarApprentices: []
    }
  };
}

function seedMissingInitialBuildings(s, now) {
  if (!s) return [];
  if (!Array.isArray(s.buildings)) s.buildings = [];
  const ids = (config.initialBuildings && config.initialBuildings()) || [1001, 2001, 75001];
  const added = [];
  const ts = Number(now) || Date.now();
  ids.forEach(function (id) {
    if (!buildingRow(s, id)) {
      const b = {
        id: Number(id), level: 1, lastCollect: ts, upgradeEnd: 0, clickCount: 0,
        order: s.buildings.length, fairys: [], apprentices: [], modules: {}
      };
      s.buildings.push(b);
      added.push(b);
    }
  });
  ensurePeakBuildings(s, ts).forEach(function (b) { added.push(b); });
  return added;
}

// ---- 配置表辅助（constant_tbconstant / hcswitch_tbhcswitch / unlock_tbcondition） ----
function rawTableSafe(name) {
  try {
    const rows = config.rawTable(String(name || ""));
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    return [];
  }
}

let constantTableRowCache = null;
function constantTableRow() {
  if (constantTableRowCache) return constantTableRowCache;
  let raw = null;
  try { raw = config.rawTable("constant_tbconstant"); } catch (e) { raw = null; }
  if (Array.isArray(raw)) constantTableRowCache = (raw[0] && typeof raw[0] === "object") ? raw[0] : {};
  else if (raw && typeof raw === "object") constantTableRowCache = raw;
  else constantTableRowCache = {};
  return constantTableRowCache;
}

function constantValue(key, fallback) {
  const row = constantTableRow();
  if (!row || !Object.prototype.hasOwnProperty.call(row, key)) return fallback;
  const v = row[key];
  if (v === undefined || v === null || v === "") return fallback;
  return v;
}

function constantNumber(key, fallback) {
  const v = constantValue(key, null);
  if (v === null) return fallback;
  const n = Array.isArray(v) ? Number(v[0]) : Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function constantPairs(key, fallback) {
  const v = constantValue(key, null);
  if (!Array.isArray(v) || !v.length) return fallback;
  return v;
}

// slg_free_energy: [[hour, amount], ...]，解析为按时间排序的发奖时段。
function constantFreeEnergySchedule(key, fallback) {
  const raw = constantValue(key || "slg_free_energy", null);
  const out = [];
  if (Array.isArray(raw)) {
    raw.forEach(function (entry) {
      if (!Array.isArray(entry) || entry.length < 2) return;
      const hour = Number(entry[0]);
      const amount = Number(entry[1]);
      if (Number.isFinite(hour) && hour >= 0 && hour <= 23 && Number.isFinite(amount) && amount > 0) {
        out.push({ hour: Math.floor(hour), amount: Math.floor(amount) });
      }
    });
  }
  out.sort(function (a, b) { return a.hour - b.hour; });
  return out.length ? out : (fallback || []);
}

function stateServerIdOf(s) {
  const sid = Number(s && s.player && s.player.serverId);
  return Number.isFinite(sid) && sid > 0 ? sid : 1;
}

let hcSwitchTableCache = null;
function hcSwitchRow(switchId) {
  const id = Number(switchId);
  if (!Number.isFinite(id) || id <= 0) return null;
  if (!hcSwitchTableCache) {
    hcSwitchTableCache = {};
    rawTableSafe("hcswitch_tbhcswitch").forEach(function (r) {
      const rid = Number(r && r.id);
      if (rid > 0) hcSwitchTableCache[String(rid)] = r;
    });
  }
  return hcSwitchTableCache[String(id)] || null;
}

function switchListMatches(expr, serverId) {
  const raw = String(expr == null ? "" : expr).trim().toLowerCase();
  if (!raw) return false;
  if (raw === "all" || raw === "*") return true;
  const tokens = raw.split(/[,;|\s]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "all" || t === "*") return true;
    const m = /^(\d+)\s*-\s*(\d+)$/.exec(t);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (serverId >= Math.min(a, b) && serverId <= Math.max(a, b)) return true;
      continue;
    }
    if (/^\d+$/.test(t) && Number(t) === serverId) return true;
  }
  return false;
}

// hcswitch_tbhcswitch 功能开关。本地单服（serverId===1）未显式关闭时，
// 对本地可玩系统（1023 仙门庆典 / 1029 聚灵峰等）返回开放，避免被官服分区表误关。
function isSwitchOpen(switchId, serverId) {
  const id = Number(switchId);
  if (!Number.isFinite(id) || id <= 0) return true;
  const sid = Number(serverId);
  const useSid = Number.isFinite(sid) && sid > 0 ? Math.floor(sid) : 1;
  const row = hcSwitchRow(id);
  if (!row) return true; // 无开关配置时与客户端 CheckSwitch 一致：默认开放
  const prod = String(row.prod_switch == null ? "" : row.prod_switch).trim().toLowerCase();
  const ori = row.ori_server_list;
  const explicitlyOff = prod === "off" || prod === "close" || prod === "closed" || prod === "0" || prod === "false";
  if (explicitlyOff) return false;
  if (useSid === 1 && (id === 1023 || id === 1029)) return true;
  if (prod === "all" || prod === "*" || prod === "on" || prod === "open" || prod === "1" || prod === "true") return true;
  if (prod && switchListMatches(prod, useSid)) return true;
  if (!prod && ori && switchListMatches(ori, useSid)) return true;
  if (ori && switchListMatches(ori, useSid)) return true;
  if (useSid === 1 && !prod && !String(ori == null ? "" : ori).trim()) return true;
  return false;
}

let unlockConditionTableCache = null;
function unlockConditionDesc(conditionId) {
  const id = Number(conditionId);
  if (!Number.isFinite(id) || id <= 0) return "";
  if (!unlockConditionTableCache) {
    unlockConditionTableCache = {};
    rawTableSafe("unlock_tbcondition").forEach(function (r) {
      const rid = Number(r && r.id);
      if (rid > 0) unlockConditionTableCache[String(rid)] = String(r.short_desc || "");
    });
  }
  return unlockConditionTableCache[String(id)] || "";
}

// ---- 聚灵峰 / 五峰建筑（8500-8504）解锁与初始化 ----
function prestigeLevelOfState(s) {
  const p = ensurePrestige(s);
  const value = Number(p.value) || 0;
  const rows = config.rawTable("prestige_tbprestige") || [];
  let level = 0;
  rows.forEach(function (row) {
    const need = Number(row.value_require) || 0;
    if (value >= need && Number(row.level) > level) level = Number(row.level);
  });
  return level;
}

function peakUnlockConditionCheck(s, reqId, param) {
  const req = Number(reqId) || 0;
  const val = Number(param) || 0;
  if (req === 8) return buildingLevel(s, 1001) >= val;
  if (req === 2) return Math.max(Number(s.player && s.player.realm) || 1, buildingLevel(s, 1001) || 1) >= val;
  if (req === 1) {
    const ctr = s.counters || {};
    return Math.max(1, Number(ctr.loginDays) || 1) >= val;
  }
  if (req === 9) return buildingLevel(s, 1001) >= val;
  if (req === 89) return prestigeLevelOfState(s) >= val;
  // 90 = TbHcSwitch 功能开关（如 1029 聚灵峰）；按 hcswitch_tbhcswitch 判断。
  if (req === 90) return isSwitchOpen(val, stateServerIdOf(s));
  return true;
}

function unlockConditionMetForState(s, unlockId) {
  const u = config.systemUnlock(Number(unlockId) || 0);
  if (!u) return true;
  const evalSet = function (reqs, params, andOr) {
    const r = Array.isArray(reqs) ? reqs : [];
    const p = Array.isArray(params) ? params : [];
    if (!r.length) return true;
    const all = Number(andOr) === 2;
    let anyOk = false;
    for (let i = 0; i < r.length; i++) {
      const ok = peakUnlockConditionCheck(s, r[i], p[i]);
      if (all && !ok) return false;
      if (!all && ok) anyOk = true;
    }
    return all ? true : anyOk;
  };
  const aOk = evalSet(u.unlock_require, u.unlock_require_param, u.and_or);
  if (aOk) return true;
  const hasB = Array.isArray(u.unlock_requireB) && u.unlock_requireB.length > 0;
  if (hasB) return evalSet(u.unlock_requireB, u.unlock_require_paramB, u.and_orB);
  return false;
}

function ensurePeakBuildings(s, now) {
  if (!s || !Array.isArray(s.buildings)) return [];
  const ts = Number(now) || Date.now();
  const added = [];
  const peakIds = [8500, 8501, 8502, 8503, 8504];
  peakIds.forEach(function (id) {
    const sys = config.buildingSystem(id);
    if (!sys) return;
    const unlockId = Number(sys.unlock_id) || (1140 + (id - 8500));
    if (!unlockConditionMetForState(s, unlockId)) return;
    const existing = buildingRow(s, id);
    if (existing) {
      if (!(Number(existing.level) > 0)) {
        existing.level = 1;
        if (!Number.isFinite(Number(existing.lastCollect)) || Number(existing.lastCollect) <= 0) existing.lastCollect = ts;
        added.push(existing);
      }
      return;
    }
    const b = {
      id: id, level: 1, lastCollect: ts, upgradeEnd: 0, clickCount: 0,
      order: s.buildings.length, fairys: [], apprentices: [], modules: {}
    };
    s.buildings.push(b);
    added.push(b);
  });
  return added;
}

function prestigePeaksObj(s, p) {
  const rows = config.rawTable("mountain_lord_tbmountainlord") || [];
  const saved = (p && p.peaks && typeof p.peaks === "object" && !Array.isArray(p.peaks)) ? p.peaks : {};
  return rows.map(function (row) {
    const peakId = Number(row.id) || 0;
    return { PeakId: peakId, FairyId: Number(saved[String(peakId)]) || 0 };
  });
}

function ensureCounters(s) {
  if (!s || typeof s !== "object") return {};
  if (!s.counters || typeof s.counters !== "object") s.counters = {};
  ["draws", "recruits", "linggen", "recruitOrReject", "arenaBattles", "radar", "worldMonsters", "guildDonate", "soldiers"].forEach(function (k) {
    if (!Number.isFinite(Number(s.counters[k]))) s.counters[k] = 0;
  });
  return s.counters;
}

function bumpCounter(s, key, delta) {
  const c = ensureCounters(s);
  c[key] = Math.max(0, (Number(c[key]) || 0) + (Number(delta) || 0));
  return c[key];
}

function ensureEvents(s) {
  if (!s || typeof s !== "object") return {};
  if (!s.events || typeof s.events !== "object") s.events = {};
  if (!Array.isArray(s.events.passed)) {
    s.events.passed = [];
    Object.keys(s.events).forEach(function (k) {
      const v = s.events[k];
      if (v && typeof v === "object" && v.pass === true && Number(k) > 0) s.events.passed.push(Number(k));
    });
  }
  if (!s.generalEvents || typeof s.generalEvents !== "object") {
    s.generalEvents = { passed: s.events.passed.slice() };
  }
  if (!Array.isArray(s.generalEvents.passed)) {
    s.generalEvents.passed = s.events.passed.slice();
  }
  return s.events;
}

function markEventPassed(s, eventId) {
  const eid = Number(eventId) || 0;
  if (eid <= 0) return;
  const ev = ensureEvents(s);
  if (ev.passed.indexOf(eid) < 0) ev.passed.push(eid);
  if (s.generalEvents && Array.isArray(s.generalEvents.passed) && s.generalEvents.passed.indexOf(eid) < 0) {
    s.generalEvents.passed.push(eid);
  }
  ev[String(eid)] = { pass: true, sweep: false, ts: Date.now(), stageId: resolveTowerStage(eid) || 0 };
}

function eventPassed(s, eventId) {
  const eid = Number(eventId) || 0;
  if (eid <= 0) return false;
  const ev = ensureEvents(s);
  if (ev.passed.indexOf(eid) >= 0) return true;
  const tdPassed = (s.td && Array.isArray(s.td.passed)) ? s.td.passed : [];
  const row = config.generalEventById(eid);
  const mappedStage = Number(row && row.battle_stage_id) || 0;
  if (mappedStage > 0 && tdPassed.indexOf(mappedStage) >= 0) return true;
  if (resolveTowerStage(eid) && tdPassed.indexOf(resolveTowerStage(eid)) >= 0) return true;
  const tdRow = eid >= TOWER_STAGE_MIN ? config.towerStage(eid) : null;
  if (tdRow) {
    const evRow = config.generalEventByStage(eid);
    if (evRow && Number(evRow.shijian_id) > 0 && ev.passed.indexOf(Number(evRow.shijian_id)) >= 0) return true;
  }
  return false;
}

function ensureShentong(s) {
  if (!s || typeof s !== "object") return { list: [], equipped: [0, 0, 0, 0] };
  if (!s.shentong || typeof s.shentong !== "object") s.shentong = { list: [], equipped: [0, 0, 0, 0] };
  if (!Array.isArray(s.shentong.list)) s.shentong.list = [];
  if (!Array.isArray(s.shentong.equipped)) s.shentong.equipped = [0, 0, 0, 0];
  while (s.shentong.equipped.length < 4) s.shentong.equipped.push(0);
  return s.shentong;
}

function shenTongInfoObj(s) {
  const st = ensureShentong(s);
  return {
    ShenTongs: st.list.map(function (x) {
      return { ShenTongId: Number(x.shenTongId) || 0, Level: Number(x.level) || 1 };
    }),
    EquippedShenTongs: st.equipped.map(Number)
  };
}

const HIDDEN_TASK_CHAIN = {
  2300001: 2300002,
  2300002: 2300003,
  2300003: 2300004,
  2300004: 2300005,
  2300005: 0
};

function countApprenticesInBuildingType(s, bType) {
  if (!s || !Array.isArray(s.buildings)) return 0;
  const seen = new Set();
  s.buildings.forEach(function (b) {
    const sys = config.buildingSystem(b.id);
    if (!sys || Number(sys.type) !== Number(bType)) return;
    (b.apprentices || []).forEach(function (id) {
      const n = Number(id);
      if (n > 0) seen.add(n);
    });
  });
  return seen.size;
}

function maxBuildingModuleLevel(s, moduleType) {
  let max = 0;
  (s && Array.isArray(s.buildings) ? s.buildings : []).forEach(function (b) {
    const mods = normalizeModuleLevel(b.modules);
    const lv = Number(mods[String(moduleType)]) || 0;
    if (lv > max) max = lv;
  });
  return max;
}

function prestigeCurrentRow(s) {
  const rows = config.table("prestige_tbprestige") || [];
  const p = ensurePrestige(s);
  const val = Math.max(Number(p.value) || 0, Number(p.maxValue) || 0);
  let hit = rows[0] || null;
  rows.forEach(function (r) {
    if (Number(r && r.value_require) <= val) hit = r;
  });
  return hit;
}

function prestigeEventsObj(p) {
  const now = Date.now();
  const out = [];
  Object.keys((p && p.events) || {}).forEach(function (k) {
    const e = p.events[k];
    if (!e || typeof e !== "object") return;
    const id = Number(e.eventId || k) || 0;
    if (id <= 0) return;
    const endTime = Number(e.endTime) || 0;
    const cdEndTime = Number(e.cdEndTime) || 0;
    if (endTime > now || cdEndTime > now) {
      out.push({ EventId: id, EndTime: endTime, CdEndTime: cdEndTime });
    }
  });
  out.sort(function (a, b) { return a.EventId - b.EventId; });
  return out;
}

function ensurePrestige(s) {
  if (!s || typeof s !== "object") return { value: 0, maxValue: 0, taskGroupId: 1001, boxRewardTime: 0, events: {}, boxClaimCount: 0 };
  if (!s.prestige || typeof s.prestige !== "object") s.prestige = {};
  const p = s.prestige;
  if (!Number.isFinite(Number(p.value))) p.value = 0;
  if (!Number.isFinite(Number(p.maxValue))) p.maxValue = Number(p.value) || 0;
  if (!Number.isFinite(Number(p.taskGroupId)) || Number(p.taskGroupId) <= 0) p.taskGroupId = 1001;
  if (!Number.isFinite(Number(p.boxRewardTime))) p.boxRewardTime = 0;
  if (!Number.isFinite(Number(p.maxValue)) || Number(p.maxValue) < Number(p.value)) p.maxValue = Number(p.value) || 0;
  if (!p.events || typeof p.events !== "object") p.events = {};
  if (!p.peaks || typeof p.peaks !== "object" || Array.isArray(p.peaks)) p.peaks = {};
  if (!Number.isFinite(Number(p.boxClaimCount)) || Number(p.boxClaimCount) < 0) p.boxClaimCount = 0;
  if (!(Number(p.boxRewardTime) > 0)) p.boxRewardTime = Date.now();
  const legacy = Number(s.items && s.items["173"]) || 0;
  if (legacy > 0) {
    p.value = (Number(p.value) || 0) + legacy;
    p.maxValue = Math.max(Number(p.maxValue) || 0, p.value);
    delete s.items["173"];
  }
  return p;
}

function prestigeLevelRequire(level) {
  const rows = config.table("prestige_tbprestige") || [];
  const lv = Number(level) || 1;
  const row = rows.find(function (r) { return Number(r.level) === lv; });
  return row ? (Number(row.value_require) || 10) : 10 * lv;
}

function prestigeGroupRow(groupId) {
  const rows = config.table("task_tbtaskprestigegroup") || [];
  return rows.find(function (r) { return Number(r.id) === Number(groupId); }) || null;
}

function ensurePrestigeTasks(s) {
  if (!s || !Array.isArray(s.tasks)) return;
  const p = ensurePrestige(s);
  const grp = prestigeGroupRow(p.taskGroupId);
  if (!grp || !Array.isArray(grp.task_id)) return;
  const have = new Set(s.tasks.map(function (t) { return Number(t.taskId); }));
  const now = Date.now();
  grp.task_id.forEach(function (id, i) {
    const tid = Number(id);
    if (tid > 0 && !have.has(tid)) {
      s.tasks.push({ taskId: tid, progress: 0, status: 0, createTime: now, expiredTime: 0, order: 500 + i });
      have.add(tid);
    }
  });
}

function prestigeQueryObj(s) {
  const p = ensurePrestige(s);
  if (s) ensurePeakBuildings(s, Date.now());
  return {
    CurValue: Number(p.value) || 0,
    MaxValue: Math.max(Number(p.maxValue) || 0, Number(p.value) || 0),
    NextBoxRewardTime: Number(p.boxRewardTime) || 0,
    CurTaskGroupId: Number(p.taskGroupId) || 1001,
    Events: prestigeEventsObj(p),
    Peaks: prestigePeaksObj(s, p)
  };
}

function technologyNodeLevel(s, nodeId) {
  if (!s || !s.technology || !s.technology.nodes) return 0;
  const rec = s.technology.nodes[String(nodeId)];
  return rec ? (Number(rec.level) || 0) : 0;
}

function soldiersTrainedInRange(s, minId, maxId) {
  let total = 0;
  if (s && s.soldiersTrained && typeof s.soldiersTrained === "object") {
    Object.keys(s.soldiersTrained).forEach(function (k) {
      const id = Number(k);
      if (id >= minId && id <= maxId) total += Number(s.soldiersTrained[k]) || 0;
    });
  }
  if (total === 0 && s && s.items) {
    Object.keys(s.items).forEach(function (k) {
      const id = Number(k);
      if (id >= minId && id <= maxId) total += Number(s.items[k]) || 0;
    });
  }
  return total;
}

function soldierCfgById(itemId) {
  const rows = config.table("soldier_tbsoldier") || [];
  return rows.find(function (r) { return Number(r.id) === Number(itemId); }) || null;
}

function soldierUnlockedAtBuilding(building, itemId) {
  if (!building) return false;
  const sys = config.buildingSystem(building.id);
  const type = sys ? Number(sys.type) || 0 : 0;
  if (!type) return false;
  const rows = (config.table("buildingv2_tbbuildingv2levelup") || []).filter(function (r) {
    return Number(r.type) === type && (Number(r.lvl) % 100) <= (Number(building.level) || 0);
  });
  return rows.some(function (r) {
    const p1 = Array.isArray(r.produce) ? r.produce : [];
    const p2 = Array.isArray(r.produceV2) ? r.produceV2 : [];
    return Number(p1[0]) === Number(itemId) || Number(p2[0]) === Number(itemId);
  });
}

function soldierTrainInfoObj(bid, rec) {
  if (!rec) {
    return { BuildingId: Number(bid), BeginTime: 0, EndTime: 0, ItemID: 0, ItemCount: 0, DestItemID: 0 };
  }
  return {
    BuildingId: Number(bid),
    BeginTime: Number(rec.beginTime) || 0,
    EndTime: Number(rec.endTime) || 0,
    ItemID: Number(rec.itemId) || 0,
    ItemCount: Number(rec.itemCount) || 0,
    DestItemID: Number(rec.destItemId) || Number(rec.itemId) || 0
  };
}

function soldierTrainNotifyObj(s, bid) {
  const map = {};
  if (s && s.soldierTrain && typeof s.soldierTrain === "object") {
    Object.keys(s.soldierTrain).forEach(function (k) {
      map[String(Number(k))] = soldierTrainInfoObj(Number(k), s.soldierTrain[k]);
    });
  }
  if (bid && !map[String(Number(bid))]) {
    map[String(Number(bid))] = soldierTrainInfoObj(Number(bid), null);
  }
  return { name: "SCNotifyUpgradeSolidersInfo", obj: { UpgradeSoliderInfo: soldierUpgradeInfoObj(s), TrainUpgradeInfos: map } };
}

function nextSoldierCfgId(itemId) {
  const cur = soldierCfgById(itemId);
  if (!cur) return 0;
  const rows = (config.table("soldier_tbsoldier") || []).slice().sort(function (a, b) {
    return (Number(a.lv) || 0) - (Number(b.lv) || 0) || (Number(a.id) || 0) - (Number(b.id) || 0);
  });
  const idx = rows.findIndex(function (r) { return Number(r.id) === Number(itemId); });
  if (idx >= 0 && idx + 1 < rows.length) return Number(rows[idx + 1].id) || 0;
  const higher = rows.find(function (r) { return (Number(r.lv) || 0) > (Number(cur.lv) || 0); });
  return higher ? Number(higher.id) || 0 : 0;
}

function trainedSoldierCount(s, itemId) {
  if (!s) return 0;
  const a = s.soldiersTrained && typeof s.soldiersTrained === "object" ? Number(s.soldiersTrained[String(itemId)]) || 0 : 0;
  const b = s.items && typeof s.items === "object" ? Number(s.items[String(itemId)]) || 0 : 0;
  return Math.max(a, b);
}

function deductTrainedSoldiers(s, itemId, count) {
  const key = String(itemId);
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (!(n > 0) || trainedSoldierCount(s, itemId) < n) return false;
  if (!s.soldiersTrained || typeof s.soldiersTrained !== "object") s.soldiersTrained = {};
  const a = Number(s.soldiersTrained[key]) || 0;
  const leftA = Math.max(0, a - n);
  if (leftA > 0) s.soldiersTrained[key] = leftA; else delete s.soldiersTrained[key];
  if (s.items && typeof s.items === "object" && Object.prototype.hasOwnProperty.call(s.items, key)) {
    const b = Number(s.items[key]) || 0;
    const leftB = Math.max(0, b - n);
    if (leftB > 0) s.items[key] = leftB; else delete s.items[key];
  }
  return true;
}

function radarTaskRow(taskId) {
  const rows = config.table("leida_tbleidatask") || [];
  return rows.find(function (r) { return Number(r.id) === Number(taskId); }) || null;
}

function radarPoolRows() {
  const rows = config.table("leida_tbleidatask") || [];
  return rows.filter(function (r) {
    const lv = Number(r.task_lvl) || 0;
    const t = Number(r.type) || 0;
    return lv === 0 && t > 0 && t <= 11 && Number(r.id) >= 200001 && Number(r.id) <= 200011;
  }).sort(function (a, b) { return Number(a.id) - Number(b.id); });
}

function ensureRadar(s, now) {
  if (!s) return { level: 1, finishedTaskCnt: 0, tasks: [] };
  if (!s.radar || typeof s.radar !== "object") s.radar = { level: 1, finishedTaskCnt: 0 };
  const r = s.radar;
  if (!Number.isFinite(Number(r.level)) || Number(r.level) <= 0) r.level = 1;
  if (!Number.isFinite(Number(r.finishedTaskCnt))) r.finishedTaskCnt = 0;
  if (!Array.isArray(r.tasks)) r.tasks = [];
  if (!Number.isFinite(Number(r.nextPersistId)) || Number(r.nextPersistId) <= 0) r.nextPersistId = 1;
  if (!Number.isFinite(Number(r.poolIndex))) r.poolIndex = 0;
  const pool = radarPoolRows();
  const ts = Number(now) || Date.now();
  const active = r.tasks.filter(function (t) { return Number(t.status) < 3; });
  while (active.length < 3 && pool.length) {
    const row = pool[Number(r.poolIndex) % pool.length];
    r.poolIndex = (Number(r.poolIndex) || 0) + 1;
    const rec = {
      persistId: r.nextPersistId++,
      taskId: Number(row.id),
      type: Number(row.type) || 0,
      startTs: ts,
      endTs: ts + 6 * 3600 * 1000,
      status: 0,
      x: 0,
      y: 0,
      energyCost: 0
    };
    r.tasks.push(rec);
    active.push(rec);
  }
  // keep the persisted list bounded
  if (r.tasks.length > 30) r.tasks = r.tasks.filter(function (t) { return Number(t.status) < 3; });
  return r;
}

function radarDataObj(s) {
  const r = ensureRadar(s, Date.now());
  return {
    RadarTasks: (r.tasks || []).filter(function (t) { return Number(t.status) < 3; }).map(function (t) {
      return {
        PersistId: Number(t.persistId) || 0,
        TaskId: Number(t.taskId) || 0,
        Type: Number(t.type) || 0,
        StartTsMillis: Number(t.startTs) || 0,
        EndTsMillis: Number(t.endTs) || 0,
        Status: Number(t.status) || 0,
        X: Number(t.x) || 0,
        Y: Number(t.y) || 0,
        EnergyCost: Number(t.energyCost) || 0,
        IsHelpMsgRead: !!t.helpRead,
        HelpedMeRoleName: Array.isArray(t.helpedMeRoleName) ? t.helpedMeRoleName.slice() : (t.helpedMeRoleName ? [String(t.helpedMeRoleName)] : []),
        IsChainTask: false,
        FromType: 0,
        RadarStoreStatus: 1,
        IsInnerCityNode: true,
        IsInnerCityNodeAssigned: Number(t.status) === 2
      };
    }),
    ReceivedHelpMap: {},
    UsedHelpMap: {},
    RadarLevel: Number(r.level) || 1,
    FinishedTaskCnt: Number(r.finishedTaskCnt) || 0,
    TaskRandLimitCnt: {},
    TaskRandLimitMs: {}
  };
}

function ensureTechnology(s) {
  if (!s || typeof s !== "object") return { nodes: {}, stages: {} };
  if (!s.technology || typeof s.technology !== "object") s.technology = { nodes: {}, stages: {} };
  if (!s.technology.nodes || typeof s.technology.nodes !== "object") s.technology.nodes = {};
  if (!s.technology.stages || typeof s.technology.stages !== "object") s.technology.stages = {};
  return s.technology;
}

function gongfaCellRow(nodeId) {
  const rows = config.table("gongfa_tbgongfacell") || [];
  return rows.find(function (r) { return Number(r.node_id) === Number(nodeId); }) || null;
}

function gongfaSubRow(nodeId, level) {
  const rows = config.table("gongfa_tbsubordinatenode") || [];
  return rows.find(function (r) {
    return Number(r.node_id) === Number(nodeId) && Number(r.level) === Number(level);
  }) || null;
}

function gongfaNodeStruct(nodeId, rec) {
  const r = rec || {};
  return {
    CfgNodeId: Number(nodeId) || 0,
    Level: Number(r.level) || 0,
    Status: Number(r.status) || 0,
    StartUpgradeTime: Number(r.startTime) || 0,
    EndUpgradeTime: Number(r.endTime) || 0,
    Helped: 0,
    HelpedCount: 0,
    HelpedMaxCount: 0
  };
}

function technologyNodeListObj(s) {
  const tech = ensureTechnology(s);
  return Object.keys(tech.nodes).map(function (k) {
    const rec = tech.nodes[k];
    return gongfaNodeStruct(Number(k), rec);
  }).filter(function (x) { return x.CfgNodeId > 0 && (x.Level > 0 || x.Status > 0); });
}

function gongfaUpgradingCount(s) {
  const tech = ensureTechnology(s);
  let n = 0;
  Object.keys(tech.nodes).forEach(function (k) {
    const rec = tech.nodes[k];
    if (rec && Number(rec.status) === 2) n++;
  });
  return n;
}

function gongfaUnlockOk(s, subRow) {
  if (!subRow) return false;
  const cond = Array.isArray(subRow.unlock_condition) ? subRow.unlock_condition : [];
  for (let i = 0; i < cond.length; i++) {
    const p = cond[i];
    if (!Array.isArray(p)) continue;
    const typ = Number(p[0]);
    const need = Number(p[1]) || 0;
    if (need <= 0) continue;
    if (typ === 47) {
      if (buildingLevel(s, 13001) < need) return false;
    }
    // unknown condition ids are treated as satisfied to keep the tree playable
  }
  return true;
}

function gongfaPrereqOk(s, subRow) {
  if (!subRow) return false;
  const grp = Array.isArray(subRow.group) ? subRow.group : [];
  for (let i = 0; i < grp.length; i++) {
    const p = grp[i];
    if (!Array.isArray(p)) continue;
    const preId = Number(p[0]) || 0;
    const preLv = Number(p[1]) || 0;
    if (preId > 0 && technologyNodeLevel(s, preId) < preLv) return false;
  }
  return true;
}

function fairyFreeState(s, now) {
  const ts = Number(now) || Date.now();
  if (!s.fairyFree || typeof s.fairyFree !== "object") s.fairyFree = { day: "", used: 0 };
  const day = todayKey(ts);
  if (s.fairyFree.day !== day) {
    s.fairyFree.day = day;
    s.fairyFree.used = 0;
  }
  const used = Math.max(0, Number(s.fairyFree.used) || 0);
  return { day: day, used: used, canFree: used < 1 };
}

function nextLocalDayStartMs(now) {
  const d = new Date(Number(now) || Date.now());
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

function fairyLotteryCostPairs(poolRow, cnt) {
  if (!poolRow) return [];
  const n = Math.max(1, Number(cnt) || 1);
  if (n === 1 && Array.isArray(poolRow.consume) && poolRow.consume.length) {
    return config.pairsToItems(poolRow.consume);
  }
  if (n > 1 && Array.isArray(poolRow.multi_consume) && poolRow.multi_consume.length) {
    const base = config.pairsToItems(poolRow.multi_consume);
    if (n === Number(poolRow.multi_count) || n === 10) return base;
    return base.map(function (it) { return { ItemId: it.ItemId, ItemNum: it.ItemNum * n }; });
  }
  return config.pairsToItems(poolRow.consume || []).map(function (it) {
    return { ItemId: it.ItemId, ItemNum: it.ItemNum * n };
  });
}

function fairyLotteryFreeInfo(s, now) {
  const st = fairyFreeState(s, now);
  const reset = nextLocalDayStartMs(now);
  return {
    RemainingCount: st.canFree ? 1 : 0,
    NextFreeTime: st.canFree ? 0 : reset,
    CanFreeLottery: st.canFree,
    DailyResetTime: reset
  };
}

function fairyLotteryWindow(now) {
  const ts = Number(now) || Date.now();
  return { LotteryId: 1, RewardStartTime: ts - 3600000, RewardEndTime: ts + 10 * 365 * 86400000 };
}

function fairyLotteryGroupObj(s, groupId, now) {
  const ts = Number(now) || Date.now();
  const st = fairyFreeState(s, ts);
  const reset = nextLocalDayStartMs(ts);
  return {
    LotteryGroupId: Number(groupId) || 1,
    NextLotteryTime: st.canFree ? 0 : reset,
    FairyLotteryV2Info: [fairyLotteryWindow(ts)],
    SumCnt: Number(s.fairyLotterySum) || 0,
    GuaranteeCnt: 0,
    LvFirstGuaranteeTook: 0,
    PoolLv: 1,
    FreeInfo: fairyLotteryFreeInfo(s, ts),
    SingleLotteryCnt: 0
  };
}

function fairyLotteryChestInfo(s) {
  return { Score: Number(s.fairyLotterySum) || 0, OpenableCount: 0, Progress: 0, ScorePerChest: 100 };
}

// ---- 宾果（活动 act_type=81，格子任务配置于 bingo_task_tbbingotaskgroup）----
let bingoTaskIdCache = null;
function bingoTaskIdSet() {
  if (!bingoTaskIdCache) {
    bingoTaskIdCache = new Set();
    (config.rawTable("bingo_task_tbbingotaskgroup") || []).forEach(function (r) {
      const tid = Number(r.bingo_task) || 0;
      if (tid > 0) bingoTaskIdCache.add(tid);
    });
  }
  return bingoTaskIdCache;
}

function isBingoTaskId(taskId) {
  return bingoTaskIdSet().has(Number(taskId) || 0);
}

function openBingoActivityIds(s) {
  const serverId = Number(s && s.player && s.player.serverId) || 1;
  return selectedActivityRows(s, serverId).filter(function (a) {
    return Number(a.act_type) === 81;
  }).map(function (a) { return Number(a.activy_id); });
}

// 将当前开放宾果活动（selectedActivityRows 中 act_type=81）的格子任务同步进
// s.tasks；缺失时初始化为 status=0 / progress=0。
function syncOpenBingoTasks(s) {
  const added = [];
  if (!s || !Array.isArray(s.tasks)) return added;
  const ids = openBingoActivityIds(s);
  if (!ids.length) return added;
  const idSet = new Set(ids);
  const now = Date.now();
  const seen = new Set();
  (config.rawTable("bingo_task_tbbingotaskgroup") || []).forEach(function (gr) {
    if (!idSet.has(Number(gr.activity_id))) return;
    const tid = Number(gr.bingo_task) || 0;
    if (tid <= 0 || seen.has(tid)) return;
    seen.add(tid);
    if (s.tasks.some(function (t) { return Number(t.taskId) === tid; })) return;
    const task = {
      taskId: tid,
      progress: 0,
      status: 0,
      createTime: now,
      expiredTime: 0,
      order: 600 + s.tasks.length
    };
    s.tasks.push(task);
    added.push(task);
  });
  return added;
}

function taskShenYouCount(s) {
  const st = s && s.extras && s.extras.newShenYou;
  if (!st || typeof st !== "object") return 0;
  let total = 0;
  Object.keys(st).forEach(function (k) {
    const rec = st[k];
    if (rec && typeof rec === "object") total += Number(rec.NormalCnt) || 0;
  });
  return total;
}

function taskPaymentCount(s) {
  let count = 0;
  const history = s && s.recharge && s.recharge.history;
  if (history && typeof history === "object") {
    Object.keys(history).forEach(function (k) {
      const n = Number(history[k]) || 0;
      if (n > 0) count += n;
    });
  }
  return count;
}

function progressResult(current, target) {
  const tgt = Math.max(1, Number(target) || 1);
  const raw = Math.max(0, Number(current) || 0);
  return { raw: raw, current: Math.min(raw, tgt), target: tgt, met: raw >= tgt };
}

// 返回 { raw, current, target, met }，无累计进度映射时返回 null。
function taskProgressInfo(s, row) {
  if (!s || !row) return null;
  const type = Number(row.task_type) || 0;
  const param = Array.isArray(row.parameter) ? row.parameter.map(Number) : [];
  const p0 = Number(param[0]) || 0;
  const p1 = Number(param[1]) || 0;
  const last = param.length ? (Number(param[param.length - 1]) || 0) : 1;
  const ctr = ensureCounters(s);
  switch (type) {
    case 7001: // [count] 斗法台挑战次数
      return progressResult(Number(ctr.arenaBattles) || 0, p0 || 1);
    case 1025: // [minSoldierId, maxSoldierId, count] 训练战斗弟子
      if (param.length > 1) return progressResult(soldiersTrainedInRange(s, p0, p1), last);
      return progressResult(Number(ctr.soldiers) || 0, p0 || last);
    case 21113: // [count] 仙门科技捐献次数
      return progressResult(Number(ctr.guildTechDonate) || 0, p0 || last);
    case 2003: // [count] 唤灵次数
      return progressResult(Math.max(Number(ctr.draws) || 0, Number(s.fairyLotterySum) || 0), p0 || 1);
    case 9900001: // [days] 登录天数
      return progressResult(loginDayNum(s), p0 || last);
    case 21109: // [count] 堪舆任务完成次数
    case 21119: // [count] 勘舆/雷达任务
      return progressResult(Math.max(Number(ctr.radar) || 0, Number(s.radar && s.radar.finishedTaskCnt) || 0), p0 || last);
    case 9900004: // [count] 消耗体力（灵域行军体力）
      return progressResult(Number(ctr.staminaSpent) || 0, p0 || last);
    case 200001: { // [itemId, count] 使用道具
      const need = param.length > 1 ? p1 : last;
      return progressResult(progressTrack.itemSpent(s, p0), need);
    }
    case 24018: // [count] 进行古宝神游次数
      return progressResult(taskShenYouCount(s), p0 || last);
    case 21115: // [count] 讨伐妖王次数
      return progressResult(Math.max(Number(ctr.bossBattleCount) || 0, Number(ctr.yaowangBattle) || 0), p0 || last);
    case 200017: // [minutes] 使用道具加速（按分钟累计）
      return progressResult(Math.floor((Number(ctr.speedUpMs) || 0) / 60000), p0 || last);
    case 21005: // [count] 仙门内互助次数
      return progressResult(Number(ctr.guildHelpCount) || 0, p0 || last);
    case 21110: // [count] 发起集结并击败妖兽次数
      return progressResult(Number(ctr.rallyMonsterWins) || 0, p0 || last);
    case 9900002: // [count] 任意付费次数
      return progressResult(taskPaymentCount(s), p0 || last);
    default:
      return null;
  }
}

function taskConditionMet(s, row) {
  if (!s || !row) return false;
  const progressKnown = taskProgressInfo(s, row);
  if (progressKnown) return progressKnown.met;
  const type = Number(row.task_type) || 0;
  const param = Array.isArray(row.parameter) ? row.parameter.map(Number) : [];
  const p0 = param[0] || 0;
  const p1 = param[1] || 0;
  const last = param.length ? param[param.length - 1] : 1;
  const ctr = ensureCounters(s);
  switch (type) {
    case 1006: // [buildingId, targetLv]
      return buildingLevel(s, p0) >= (p1 || last);
    case 24068: // [eventId, count] -> general_event (or mapped TD stage) passed
      return eventPassed(s, p0);
    case 30001: // [buildingType, count] -> apprentices appointed to buildings of that type
      return countApprenticesInBuildingType(s, p0) >= (p1 || last);
    case 23034: // [moduleType, targetLv]
      return maxBuildingModuleLevel(s, p0) >= (p1 || last);
    case 30014: // [count] candidates recruited or rejected at the spirit-root stele
      return (Number(ctr.recruitOrReject) || 0) >= (p0 || last);
    case 6001: // [barrierId, 1]
      return Number(s.battle && s.battle.pass) >= p0;
    case 4010: { // [targetLv, count]
      const need = param.length > 1 ? p1 : 1;
      const hit = (s.fairies || []).filter(function (f) { return (Number(f.level) || 0) >= p0; }).length;
      return hit >= need;
    }
    case 4011: { // [targetStar, count]
      const need = param.length > 1 ? p1 : 1;
      const hit = (s.fairies || []).filter(function (f) { return (Number(f.star) || 0) >= p0; }).length;
      return hit >= need;
    }
    case 2002: // [count] fairy draws
      return Math.max(Number(ctr.draws) || 0, Number(s.fairyLotterySum) || 0) >= (p0 || 1);
    case 26001: // [tdStageId, 1]
      return !!(s.td && Array.isArray(s.td.passed) && s.td.passed.indexOf(p0) >= 0);
    case 21001: // [1] joined/created guild
      return !!s.guild;
    case 23007: // [count] 仙舟押送
      return (Number(ctr.xianzhou) || 0) >= (p0 || last);
    case 21103: { // [monsterLv, count] world map monsters of at least monsterLv
      const need = param.length > 1 ? p1 : 1;
      const kills = s.worldMonsterKills && typeof s.worldMonsterKills === "object" ? s.worldMonsterKills : {};
      let hit = 0;
      Object.keys(kills).forEach(function (lv) {
        if (Number(lv) >= p0) hit += Number(kills[lv]) || 0;
      });
      if (hit === 0 && (!s.worldMonsterKills || !Object.keys(s.worldMonsterKills).length)) {
        hit = Number(ctr.worldMonsters) || 0;
      }
      return hit >= need;
    }
    case 21121: // [count] guild tech donate (prestige task)
      return (Number(ctr.guildTechDonate) || 0) >= (p0 || last);
    case 22006: // [gongfaNodeId, level]
      return technologyNodeLevel(s, p0) >= (param.length > 1 ? p1 : 1);
    case 1032: { // [prestigeLevel] 宗门威望达到 N 点（按 prestige_tbprestige 阈值）
      return (Number(ensurePrestige(s).value) || 0) >= prestigeLevelRequire(p0 || 1);
    }
    case 1031: // limited challenge milestones (not part of main flow)
      return (Number(ctr.limitedChallenge) || 0) >= (p0 || 1);
    case 1030: // submitted-items progress (CSTaskSubmitItemsReq)
      return (Number(s.taskSubmitted) || 0) >= (p0 || last);
    default:
      return false;
  }
}

function evaluateTasks(state) {
  const s = state;
  if (!s || !Array.isArray(s.tasks)) return [];
  const now = Date.now();
  const dirty = new Set();

  // 当前开放的宾果活动格子任务同步进任务列表（新增条目也会推送给客户端）。
  syncOpenBingoTasks(s).forEach(function (t) { dirty.add(t); });

  const addTask = function (taskId) {
    const id = Number(taskId) || 0;
    if (id <= 0) return null;
    const found = s.tasks.find(function (x) { return Number(x.taskId) === id; });
    if (found) return found;
    const t = { taskId: id, progress: 0, status: 0, createTime: now, expiredTime: 0, order: 400 + s.tasks.length };
    s.tasks.push(t);
    dirty.add(t);
    return t;
  };

  // 2300005 becomes available once 2300004 is completed AND building 1001 reached Lv >= 4.
  if (buildingLevel(s, 1001) >= 4) {
    const t4 = s.tasks.find(function (x) { return Number(x.taskId) === 2300004; });
    const has5 = s.tasks.some(function (x) { return Number(x.taskId) === 2300005; });
    if (t4 && Number(t4.status) === 2 && !has5) addTask(2300005);
  }

  let iter = 0;
  let progressed = true;
  while (progressed && iter < 16) {
    progressed = false;
    iter++;
    const ids = s.tasks.map(function (t) { return Number(t.taskId); });
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const t = s.tasks.find(function (x) { return Number(x.taskId) === id; });
      if (!t || Number(t.status) !== 0) continue;
      const row = config.taskRow(id);
      if (!row) continue;
      if (isBingoTaskId(id)) {
        const prog = taskProgressInfo(s, row);
        if (prog) {
          const shown = prog.met ? Math.max(1, prog.target) : Math.min(prog.raw, prog.target);
          if (Number(t.progress) !== shown) { t.progress = shown; dirty.add(t); }
          if (prog.met) {
            t.progress = Math.max(1, prog.target);
            t.status = 1;
            dirty.add(t);
            progressed = true;
          }
          continue;
        }
      }
      const isHidden = Number(row.task_system) === 23;
      if (isHidden) {
        if (id === 2300005 && buildingLevel(s, 1001) < 4) continue;
        if (!taskConditionMet(s, row)) continue;
        const param = Array.isArray(row.parameter) ? row.parameter : [];
        const target = param.length ? (Number(param[param.length - 1]) || 1) : 1;
        t.progress = Math.max(1, target);
        t.status = 2;
        dirty.add(t);
        const nextId = HIDDEN_TASK_CHAIN[id] || 0;
        if (nextId > 0) {
          if (nextId === 2300005) {
            if (buildingLevel(s, 1001) >= 4) addTask(nextId);
          } else {
            addTask(nextId);
          }
        }
        progressed = true;
        break;
      }
      const unlockId = Number(row.unlock_task_id) || 0;
      if (unlockId > 0) {
        const pre = s.tasks.find(function (x) { return Number(x.taskId) === unlockId; });
        // Client hides/finishes a task only after its unlock_task_id is received.
        if (!pre || Number(pre.status) !== 2) continue;
      }
      if (!taskConditionMet(s, row)) continue;
      const param = Array.isArray(row.parameter) ? row.parameter : [];
      const target = param.length ? (Number(param[param.length - 1]) || 1) : 1;
      t.progress = Math.max(1, target);
      t.status = 1;
      dirty.add(t);
      progressed = true;
    }
  }

  return Array.from(dirty).map(function (t) {
    return {
      TaskId: Number(t.taskId),
      Progress: Number(t.progress) || 0,
      Status: Number(t.status) || 0,
      CreateTime: Number(t.createTime) || now,
      ExpiredTime: Number(t.expiredTime) || 0
    };
  });
}

function taskChangedPush(s, changed) {
  if (!changed || !changed.length) return null;
  return { name: "SCTaskChangedNotifyResp", obj: { RoleId: s.player.roleId, Tasks: changed } };
}

// Evaluate tasks after a real progress event, persist any changes and append
// SCTaskChangedNotifyResp so the client updates immediately.
function appendTaskChanges(s, out) {
  const changed = evaluateTasks(s);
  if (changed.length) store.save();
  const push = taskChangedPush(s, changed);
  if (push && Array.isArray(out)) out.push(push);
  return changed;
}

function mailListObj(s) {
  // Deleted mail must never appear in the list / login push.
  return (s.mails || []).filter(function (m) { return !m.delStatus; }).map(function (m) {
    return {
      MailId: m.mailUid || m.mailId,
      MailType: m.mailType,
      SenderId: m.senderId,
      SenderName: m.senderName,
      Status: m.attachStatus ? 2 : 0,
      Title: m.title,
      Content: m.content,
      Attachments: m.attachments || {},
      CreateTime: m.createTime,
      ExpireTime: m.expireTime
    };
  });
}

// MailNxInfo (the mail channel API used by the current client build).
function mailNxObj(m) {
  return {
    MailUId: m.mailUid,
    MailChannel: m.channel,
    SenderId: m.senderId,
    SenderName: m.senderName,
    ReadStatus: m.readStatus || 0,
    AttachStatus: m.attachStatus || 0,
    DelStatus: m.delStatus || 0,
    Title: m.title || "",
    Content: m.content || "",
    Attachments: m.attachments || {},
    CreateTimeMs: m.createTime,
    ExpireTimeMs: m.expireTime,
    ContentArgs: m.contentArgs || "{}",
    CfgId: m.cfgId || 0,
    IsFavorite: !!m.favorite
  };
}

function mailsForChannel(s, channel) {
  return (s.mails || []).filter(function (m) {
    return Number(m.channel) === Number(channel) && !m.delStatus;
  });
}

function mailNxResp(s, channel, extra) {
  const list = mailsForChannel(s, channel);
  const mailIds = list.map(function (m) { return m.mailUid; });
  const mails = {};
  list.forEach(function (m) { mails[String(m.mailUid)] = mailNxObj(m); });
  const notRead = list.filter(function (m) { return !m.readStatus; }).map(function (m) { return m.mailUid; });
  const notTaken = list.filter(function (m) {
    return !m.attachStatus && Object.keys(m.attachments || {}).length > 0;
  }).map(function (m) { return m.mailUid; });
  const favorites = list.filter(function (m) { return !!m.favorite; });
  return Object.assign({
    MailChannel: Number(channel),
    MailIds: mailIds,
    Mails: mails,
    GatherMailIds: [],
    NotReadMailIds: notRead,
    NotTakenMailIds: notTaken,
    MailCfgIds: [],
    FavoriteMailCount: favorites.length,
    FavoriteMailIds: favorites.map(function (m) { return m.mailUid; })
  }, extra || {});
}

function mailNxNotifyObj(s) {
  const notRead = {};
  const notTake = {};
  const total = {};
  // Always emit zeros for common channels so the client can clear stale red dots.
  [0, 1, 2, 3, 4].forEach(function (ch) { notRead[ch] = 0; notTake[ch] = 0; total[ch] = 0; });
  (s.mails || []).forEach(function (m) {
    if (m.delStatus) return;
    const ch = Number(m.channel) || 1;
    total[ch] = (total[ch] || 0) + 1;
    if (!m.readStatus) notRead[ch] = (notRead[ch] || 0) + 1;
    if (!m.attachStatus && Object.keys(m.attachments || {}).length > 0) notTake[ch] = (notTake[ch] || 0) + 1;
  });
  return { NotReadMailCnt: notRead, NotTakeMailCnt: notTake, TotalMailCnt: total };
}

// ---- item rewards with official auto_type conversion (disciples etc.) ----
let itemCfgMap = null;
let discipleCfgMap = null;
let discipleAttrMap = null;
let discipleAttrPoolMap = null;
let localizeZh = null;

function itemConfigById(itemId) {
  if (!itemCfgMap) {
    itemCfgMap = new Map();
    (config.table("item_tbitems") || []).forEach(function (row) { itemCfgMap.set(Number(row.id), row); });
  }
  return itemCfgMap.get(Number(itemId)) || null;
}
let levelGiftByItem = null;
function levelGiftRowsByItem(itemId) {
  if (!levelGiftByItem) {
    levelGiftByItem = new Map();
    (config.rawTable("item_tblevelgift") || []).forEach(function (row) {
      const iid = Number(row.item_id);
      if (!iid) return;
      if (!levelGiftByItem.has(iid)) levelGiftByItem.set(iid, []);
      levelGiftByItem.get(iid).push(row);
    });
  }
  return levelGiftByItem.get(Number(itemId)) || null;
}
function discipleConfigById(cfgId) {
  if (!discipleCfgMap) {
    discipleCfgMap = new Map();
    (config.table("disciple_tbdisciple") || []).forEach(function (row) { discipleCfgMap.set(Number(row.id), row); });
  }
  return discipleCfgMap.get(Number(cfgId)) || null;
}
function discipleAttrById(attrId) {
  if (!discipleAttrMap) {
    discipleAttrMap = new Map();
    (config.table("disciple_tbdiscipleattr") || []).forEach(function (row) { discipleAttrMap.set(Number(row.id), row); });
  }
  return discipleAttrMap.get(Number(attrId)) || null;
}
function discipleAttrPoolById(poolId) {
  if (!discipleAttrPoolMap) {
    discipleAttrPoolMap = new Map();
    (config.table("disciple_tbdiscipleattrpool") || []).forEach(function (row) { discipleAttrPoolMap.set(Number(row.attr_pool_id), row); });
  }
  return discipleAttrPoolMap.get(Number(poolId)) || null;
}
function discipleLocalizedName(key, fallback) {
  if (!localizeZh) {
    try { localizeZh = config.table("localization_Chinese") || {}; } catch (e) { localizeZh = {}; }
  }
  const txt = key && localizeZh[key];
  return typeof txt === "string" && txt ? txt : fallback;
}
function firstNumeric(list, fallback) {
  if (!Array.isArray(list) || !list.length) return fallback;
  const n = Number(list[0]);
  return Number.isFinite(n) ? n : fallback;
}
let discipleImageRowsCache = null;
let discipleImageMapCache = null;
let discipleNameFullIdsCache = null;
let discipleNameFullMapCache = null;
let discipleAttrFirstIdByAttrIdCache = null;
function discipleImageRows() {
  if (!discipleImageRowsCache) {
    discipleImageRowsCache = (config.rawTable("disciple_tbdiscipleimage") || []).filter(function (r) {
      return r && Number(r.id) > 0 && String(r.headshot || "").trim() !== "";
    }).sort(function (a, b) { return Number(a.id) - Number(b.id); });
    discipleImageMapCache = new Map();
    discipleImageRowsCache.forEach(function (r) { discipleImageMapCache.set(Number(r.id), r); });
  }
  return discipleImageRowsCache;
}
function discipleImageRowById(id) {
  discipleImageRows();
  return discipleImageMapCache.get(Number(id)) || null;
}
function discipleProfileSeed(a) {
  const id = Number(a && a.id) || 0;
  const cfgId = Number(a && a.configId) || 0;
  return Math.abs(id * 131 + cfgId * 17 + 7);
}
function recruitPickWeightedIndex(weights, rng) {
  const arr = Array.isArray(weights) ? weights : [];
  let total = 0;
  for (let i = 0; i < arr.length; i++) {
    const w = Number(arr[i]);
    if (Number.isFinite(w) && w > 0) total += w;
  }
  const rand = typeof rng === "function" ? rng : Math.random;
  if (!(total > 0)) return arr.length ? Math.floor(rand() * arr.length) : -1;
  let roll = rand() * total;
  for (let i = 0; i < arr.length; i++) {
    const w = Number(arr[i]);
    if (!Number.isFinite(w) || w <= 0) continue;
    roll -= w;
    if (roll <= 0) return i;
  }
  return arr.length - 1;
}
// 客户端 DiscipleInfoData.GetHeadPathByApprentice：
// - Outward 非 0 时读 TbDiscipleImage[Outward].headshot（场景 spine 与界面头像共用）；
// - Outward 为 0 时回退读 TbDisciple[ConfigID].page。
// type=2 的通用模板弟子（灵根试炼/道具自动收徒/招募抽卡）page 为空，必须分配
// 与其性别匹配的合法 TbDiscipleImage id，否则场景与界面都加载不到模型。
function pickDiscipleOutward(row, seed, avoidSet) {
  const page = row && row.page ? String(row.page).trim() : "";
  if (page) return 0;
  const rows = discipleImageRows();
  if (!rows.length) return 0;
  const gender = Number(row && row.gender) || 1;
  let list = rows.filter(function (r) {
    const id = Number(r.id) || 0;
    return Number(r.gender) === gender && id >= 101 && id <= 230;
  });
  if (!list.length) list = rows.filter(function (r) { return Number(r.gender) === gender; });
  if (!list.length) list = rows;
  const len = list.length;
  const idx = Math.abs(Math.floor(Number(seed) || 0)) % len;
  for (let k = 0; k < len; k++) {
    const id = Number(list[(idx + k) % len].id) || 0;
    if (id > 0 && (!avoidSet || !avoidSet.has(id))) return id;
  }
  return Number(list[idx].id) || 0;
}
function discipleNameFullIds() {
  if (!discipleNameFullIdsCache) {
    discipleNameFullIdsCache = (config.rawTable("name_tbnamedisciplefull") || [])
      .map(function (r) { return Number(r && r.id) || 0; })
      .filter(function (id) { return id > 0; })
      .sort(function (a, b) { return a - b; });
  }
  return discipleNameFullIdsCache;
}
function discipleNameFullMap() {
  if (!discipleNameFullMapCache) {
    discipleNameFullMapCache = new Map();
    (config.rawTable("name_tbnamedisciplefull") || []).forEach(function (r) {
      const id = Number(r && r.id) || 0;
      if (id > 0) discipleNameFullMapCache.set(id, String(r.name || ""));
    });
  }
  return discipleNameFullMapCache;
}
function discipleAttrFirstIdByAttrId(attrId) {
  if (!discipleAttrFirstIdByAttrIdCache) {
    discipleAttrFirstIdByAttrIdCache = new Map();
    (config.table("disciple_tbdiscipleattr") || []).forEach(function (row) {
      const key = Number(row && row.attr_id);
      if (key > 0 && !discipleAttrFirstIdByAttrIdCache.has(key)) {
        discipleAttrFirstIdByAttrIdCache.set(key, Number(row.id) || 0);
      }
    });
  }
  return discipleAttrFirstIdByAttrIdCache.get(Number(attrId)) || 0;
}
function isValidDiscipleNameId(nameId) {
  const n = Number(nameId) || 0;
  return n > 0 && discipleNameFullIds().indexOf(n) >= 0;
}
// 客户端 GetNameByApprentice 对 type=2 的普通弟子只认 NameID（查 TbNameDiscipleFull，
// 1..1000），忽略服务端下发的 Name 字符串；NameID=0 会导致界面名字为空。
function pickDiscipleNameId(row, seed, avoidSet) {
  if (!row || Number(row.type) === 1) return 0;
  const ids = discipleNameFullIds();
  if (!ids.length) return 0;
  const len = ids.length;
  const idx = Math.abs(Math.floor(Number(seed) || 0)) % len;
  for (let k = 0; k < len; k++) {
    const id = ids[(idx + k) % len];
    if (!avoidSet || !avoidSet.has(id)) return id;
  }
  return ids[idx];
}
function effectiveDiscipleOutward(a, row) {
  const cfg = row || discipleConfigById(a && a.configId);
  const page = cfg && cfg.page ? String(cfg.page).trim() : "";
  const stored = Number(a && a.outward) || 0;
  const img = stored > 0 ? discipleImageRowById(stored) : null;
  if (page) return img ? stored : 0;
  if (img && String(img.headshot || "").trim() !== "") return stored;
  return pickDiscipleOutward(cfg, discipleProfileSeed(a));
}
function effectiveDiscipleNameId(a, row) {
  const cfg = row || discipleConfigById(a && a.configId);
  if (cfg && Number(cfg.type) === 1) return 0;
  const stored = Number(a && a.nameId) || 0;
  if (isValidDiscipleNameId(stored)) return stored;
  return pickDiscipleNameId(cfg, discipleProfileSeed(a));
}

// Build a full official Disciple instance from disciple_tbdisciple so the
// client's job-matching (Attrs + Realm effect) and death checks work.
// opts: { id?, avoidNameIds?, avoidOutwards?, rng? }
// - lingGen stores the selected attr_pool_id (client GetLingGenCfg looks up
//   TbDiscipleAttrPool[LingGen] then TbDiscipleLinggen[pool.linggen]).
// - attr_pool entries are weighted ([pool_id, weight]); one pool is chosen and
//   attr_num attributes are drawn from its attr_group by attr_weight without
//   replacement so candidates from the same template can still roll differently.
function buildDiscipleFromConfig(s, cfgId, now, opts) {
  const row = discipleConfigById(cfgId);
  if (!row) return null;
  const o = opts && typeof opts === "object" ? opts : {};
  const rng = typeof o.rng === "function" ? o.rng : Math.random;
  const attrs = [];
  const seen = new Set();
  function addAttr(id) {
    const n = Number(id);
    if (n > 0 && !seen.has(n) && discipleAttrById(n)) { seen.add(n); attrs.push(n); }
  }
  (row.special_attr || []).forEach(function (v) {
    addAttr(Array.isArray(v) ? v[0] : v);
  });
  const poolPairs = (Array.isArray(row.attr_pool) ? row.attr_pool : []).map(function (pair) {
    return {
      poolId: Number(Array.isArray(pair) ? pair[0] : pair) || 0,
      weight: Number(Array.isArray(pair) ? pair[1] : 1)
    };
  }).filter(function (p) {
    return p.poolId > 0 && !!discipleAttrPoolById(p.poolId);
  });
  let lingGen = 0;
  if (poolPairs.length) {
    const pickIdx = recruitPickWeightedIndex(poolPairs.map(function (p) { return p.weight; }), rng);
    const chosen = pickIdx >= 0 ? poolPairs[Math.min(pickIdx, poolPairs.length - 1)] : poolPairs[0];
    const pool = chosen ? discipleAttrPoolById(chosen.poolId) : null;
    if (chosen && pool) {
      lingGen = chosen.poolId;
      const groupIds = [];
      const groupWeights = [];
      (Array.isArray(pool.attr_group) ? pool.attr_group : []).forEach(function (raw, idx) {
        const id = Number(Array.isArray(raw) ? raw[0] : raw);
        if (id > 0 && discipleAttrById(id) && !seen.has(id)) {
          groupIds.push(id);
          const w = Array.isArray(pool.attr_weight) ? Number(pool.attr_weight[idx]) : 1;
          groupWeights.push(Number.isFinite(w) && w > 0 ? w : 1);
        }
      });
      const wantPoolAttrs = Math.max(0, Math.floor(Number(row.attr_num) || 0));
      for (let k = 0; k < wantPoolAttrs && groupIds.length > 0; k++) {
        const idx = recruitPickWeightedIndex(groupWeights, rng);
        if (idx < 0 || idx >= groupIds.length) break;
        addAttr(groupIds[idx]);
        groupIds.splice(idx, 1);
        groupWeights.splice(idx, 1);
      }
    }
  }
  (row.normal_attr || []).forEach(function (pair) {
    const wantAttrId = Number(Array.isArray(pair) ? pair[0] : pair);
    if (!wantAttrId) return;
    const id = discipleAttrFirstIdByAttrId(wantAttrId);
    if (id > 0) addAttr(id);
  });
  const tconst = config.table("constant_tbconstant");
  const constRow = Array.isArray(tconst) ? tconst[0] : tconst;
  const timeRatio = Number(constRow && constRow.disciple_time_ratio) || 60;
  const age = firstNumeric(row.age, 18);
  const lifetime = firstNumeric(row.lifetime, 100);
  const owned = Array.isArray(s && s.apprentices) ? s.apprentices : [];
  const waiting = Array.isArray(s && s.buildingApprentices) ? s.buildingApprentices : [];
  const maxId = owned.concat(waiting).reduce(function (m, a) { return Math.max(m, Number(a && a.id) || 0); }, 1000);
  const explicitId = Math.floor(Number(o.id) || 0);
  const id = explicitId > 0 ? explicitId : maxId + 1;
  const remainYears = Math.max(1, lifetime - age);
  const profileSeed = Math.abs(id * 131 + Number(row.id) * 17 + 7);
  const avoidNameIds = o.avoidNameIds instanceof Set ? o.avoidNameIds : null;
  const avoidOutwards = o.avoidOutwards instanceof Set ? o.avoidOutwards : null;
  return {
    id: id,
    configId: Number(row.id),
    nameId: pickDiscipleNameId(row, profileSeed, avoidNameIds),
    outward: pickDiscipleOutward(row, profileSeed, avoidOutwards),
    name: discipleLocalizedName(row.name, "弟子·" + id),
    realm: Number(row.jingjie_initial) || 1001,
    exp: 0,
    age: age,
    lifetime: lifetime,
    deathTime: (now || Date.now()) + remainYears * 60 * timeRatio * 1000,
    buildingId: 0,
    createTime: now || Date.now(),
    potential: firstNumeric(row.potential, 0),
    produce: firstNumeric(row.produce, 0),
    manage: firstNumeric(row.manage, 0),
    outdoor: firstNumeric(row.outdoor, 0),
    ability: firstNumeric(row.ability, 0),
    species: Number(row.species) || 1,
    lingGen: lingGen,
    attrs: attrs
  };
}
// Returns true when the item was consumed by auto conversion (never put in bag).
let fairyCfgMapCache = null;
function fairyCfgById(cfgId) {
  if (!fairyCfgMapCache) {
    fairyCfgMapCache = new Map();
    (config.table("character_tbfairy") || []).forEach(function (row) {
      fairyCfgMapCache.set(Number(row.id), row);
    });
  }
  return fairyCfgMapCache.get(Number(cfgId)) || null;
}

function addFairyFromConfig(s, cfgId, count) {
  if (!Array.isArray(s.fairies)) s.fairies = [];
  const row = fairyCfgById(cfgId);
  let changed = false;
  for (let i = 0; i < Math.max(1, Number(count) || 1); i++) {
    const owned = s.fairies.find(function (f) { return Number(f.cfgId) === Number(cfgId); });
    if (!owned) {
      s.fairies.push({
        cfgId: Number(cfgId),
        level: 1,
        star: row ? (Number(row.init_star) || 0) : 0,
        starStage: 0
      });
      changed = true;
    } else if (row && Number(row.debris_id) > 0) {
      // Duplicate fairies convert into their debris item.
      const debrisId = Number(row.debris_id);
      s.items[String(debrisId)] = (Number(s.items[String(debrisId)]) || 0) + (Number(row.debris_num) || 10);
      changed = true;
    }
  }
  return changed;
}

function tryAutoConvertItem(s, itemId, count, now) {
  if (!(count > 0)) return false;
  const cfg = itemConfigById(itemId);
  if (!cfg) return false;
  const autoType = Number(cfg.auto_type) || 0;
  if (autoType === 9) {
    // 特权/建造队列激活道具（95/96 等）：auto_id [[特权卡ID, 天数]]，-1 表示永久。
    const privPairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    let matched = false;
    const stack = Math.max(1, Number(count) || 1);
    privPairs.forEach(function (p) {
      const cid = Number(p[0]);
      const days = Number(p[1]);
      // 有期限的特权道具（如 91/92/95）按数量叠加天数；-1 表示永久。
      const effDays = days === 0 ? undefined : (days > 0 ? days * stack : days);
      const res = buildQueue.activatePrivilegeCard(s, cid, { days: effDays }, config, now || Date.now());
      if (res.row) matched = true;
    });
    return matched;
  }
  if (autoType === 28) {
    // Prestige item (173): auto-converts into the account's 宗门威望 value.
    const p = ensurePrestige(s);
    p.value = (Number(p.value) || 0) + Number(count);
    p.maxValue = Math.max(Number(p.maxValue) || 0, p.value);
    return true;
  }
  if (autoType === 30) {
    // Pet item (1913..1919): converts into an owned pet (TbPet id).
    if (!Array.isArray(s.pets)) s.pets = [];
    let converted = false;
    const petPairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    petPairs.forEach(function (pair) {
      const pid = Number(pair[0]);
      const copies = Math.max(1, Number(pair[1]) || 1) * Number(count || 1);
      for (let i = 0; i < copies; i++) {
        if (s.pets.some(function (x) { return Number(x.petId) === pid; })) continue;
        s.pets.push({
          petId: pid,
          level: 1,
          realm: 1,
          contracted: false,
          favorability: 0,
          contractCount: 0,
          capturedAt: now || Date.now(),
          refine: {},
          power: 0
        });
        converted = true;
      }
    });
    return converted;
  }
  if (autoType === 7) {
    // 造化至宝激活道具（42/44/46/124）自动转为持有道具（43/45/47/125）。
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    let converted = false;
    const stack = Math.max(1, Number(count) || 1);
    pairs.forEach(function (p) {
      const tid = Number(p[0]);
      const copies = Math.max(1, Number(p[1]) || 1) * stack;
      if (tid > 0) { addItem(s, tid, copies); converted = true; }
    });
    return converted;
  }
  if (autoType === 10000) {
    // VIP 特权时间道具（191/192/193/194）：auto_id [[1, 天数]]，按数量顺延 VipEndTime。
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    let converted = false;
    const stack = Math.max(1, Number(count) || 1);
    pairs.forEach(function (p) {
      vip.addVipPrivilegeTime(s, (Number(p[1]) || 0) * stack, now || Date.now());
      converted = true;
    });
    return converted;
  }
  if (autoType === 10001) {
    // VIP 仙尊经验道具（2727..2730）：auto_id [[1, 经验]]，自动转为道具 40（vip_exp）。
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    let gain = 0;
    const stack = Math.max(1, Number(count) || 1);
    pairs.forEach(function (p) {
      const v = Number(p[0]) === 1 ? (Number(p[1]) || 0) : 0;
      if (v > 0) gain += v * stack;
    });
    if (gain > 0) { addItem(s, 40, gain); return true; }
    return false;
  }
  if (autoType === 1) {
    // 仙器（artfact_tbartfact）：auto_id [[仙器ID, 数量]]
    const rows = config.rawTable("artfact_tbartfact") || [];
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    if (!pairs.length) return false;
    if (!s.artfacts || typeof s.artfacts !== "object") s.artfacts = {};
    const stack = Math.max(1, Number(count) || 1);
    let converted = false;
    pairs.forEach(function (p) {
      const aid = Number(p[0]);
      const row = rows.find(function (r) { return Number(r.id) === aid; });
      if (!row) return;
      const copies = Math.max(1, Number(p[1]) || 1) * stack;
      for (let i = 0; i < copies; i++) {
        if (!s.artfacts[String(aid)]) {
          s.artfacts[String(aid)] = { id: aid, star: Number(row.init_star) || 1 };
        } else if (Number(row.debris_id) > 0) {
          s.items[String(row.debris_id)] = (Number(s.items[String(row.debris_id)]) || 0) + Math.max(1, Number(row.repeated_num) || 1);
        }
        converted = true;
      }
    });
    return converted;
  }
  if (autoType === 3) {
    // 古宝/天书（treasure_tbtreasure）：auto_id [[古宝ID, 数量]]
    const rows = config.rawTable("treasure_tbtreasure") || [];
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    if (!pairs.length) return false;
    const sutra = ensureItemSutraState(s);
    const treasureData = ensureItemTreasureData(s);
    const stack = Math.max(1, Number(count) || 1);
    let converted = false;
    pairs.forEach(function (p) {
      const tid = Number(p[0]);
      const row = rows.find(function (r) { return Number(r.id) === tid; });
      if (!row) return;
      const copies = Math.max(1, Number(p[1]) || 1) * stack;
      for (let i = 0; i < copies; i++) {
        const ownedSutra = sutra.list.find(function (x) { return Number(x.id) === tid; });
        const ownedTreasure = treasureData.list[String(tid)];
        if (!ownedSutra && !ownedTreasure) {
          sutra.list.push({ id: tid, starLvl: Number(row.init_star) || 1 });
          treasureData.list[String(tid)] = { id: tid, star: Number(row.init_star) || 1 };
        } else {
          if (!ownedSutra) sutra.list.push({ id: tid, starLvl: Number(row.init_star) || 1 });
          if (!ownedTreasure) treasureData.list[String(tid)] = { id: tid, star: Number(ownedSutra && ownedSutra.starLvl) || 1 };
          const debris = Number(row.debris) || 0;
          if (debris > 0) {
            const n = Math.max(1, Number(row.debris_convert) || 1);
            s.items[String(debris)] = (Number(s.items[String(debris)]) || 0) + n;
          }
        }
        converted = true;
      }
    });
    return converted;
  }
  if (autoType === 6) {
    // 仙门经验：有仙门时增加仙门经验，无仙门保留在背包待入盟后使用。
    const g = guildState(s);
    if (!g) return false;
    g.exp = Math.max(0, (Number(g.exp) || 0) + Math.max(1, Number(count) || 1));
    guildState(s);
    return true;
  }
  if (autoType === 8) {
    // 主角外观皮肤（show_tbshowresource）：auto_id [[外观ID, 天数/-1]]
    const rows = config.rawTable("show_tbshowresource") || [];
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    if (!pairs.length) return false;
    const sd = ensureSkinData(s);
    const stack = Math.max(1, Number(count) || 1);
    let converted = false;
    pairs.forEach(function (p) {
      const cid = Number(p[0]);
      const row = rows.find(function (r) { return Number(r.id) === cid; });
      if (!row) return;
      const days = Number(p[1]);
      const expire = days > 0 ? (Number(now) || Date.now()) + days * stack * 24 * 3600 * 1000 : -1;
      const cur = sd.owned[String(cid)];
      if (!cur) {
        sd.owned[String(cid)] = { status: row.default_wear ? 2 : 1, expireTime: expire };
      } else if (Number(cur.expireTime) !== -1) {
        if (expire === -1) cur.expireTime = -1;
        else if (expire > 0) cur.expireTime = Math.max(Number(cur.expireTime) || 0, expire);
        cur.status = Number(cur.status) === 2 ? 2 : 1;
      }
      converted = true;
    });
    return converted;
  }
  if (autoType === 10) {
    // 甘霖：提升仙门灵池灵气值。
    const g = guildState(s);
    if (!g) return false;
    g.spiritPoolExp = Math.max(0, (Number(g.spiritPoolExp) || 0) + Math.max(1, Number(count) || 1));
    return true;
  }
  if (autoType === 11) {
    // 堪舆任务道具：自动获取对应类型堪舆任务。
    const r = ensureRadar(s, Number(now) || Date.now());
    const pool = radarPoolRows();
    const stack = Math.max(1, Number(count) || 1);
    let added = false;
    const ts = Number(now) || Date.now();
    for (let i = 0; i < stack && pool.length; i++) {
      const row = pool[(Number(r.poolIndex) || 0) % pool.length];
      r.poolIndex = (Number(r.poolIndex) || 0) + 1;
      r.tasks.push({
        persistId: r.nextPersistId++,
        taskId: Number(row.id),
        type: Number(row.type) || 0,
        startTs: ts,
        endTs: ts + Math.max(60000, Number(row.save_time) || 6 * 3600 * 1000),
        status: 0,
        x: 0,
        y: 0,
        energyCost: 0
      });
      added = true;
    }
    return added;
  }
  if (autoType === 12) {
    // 神兵/古兵装备（godgear_tbgear）：auto_id [[装备CfgId, 数量]]
    const rows = config.rawTable("godgear_tbgear") || [];
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    if (!pairs.length) return false;
    if (!Array.isArray(s.gears)) s.gears = [];
    let nextUid = s.gears.reduce(function (m, g) { return Math.max(m, Number(g && g.uid) || 0); }, 0) + 1;
    const stack = Math.max(1, Number(count) || 1);
    let converted = false;
    pairs.forEach(function (p) {
      const gid = Number(p[0]);
      const row = rows.find(function (r) { return Number(r.id) === gid; });
      if (!row) return;
      const copies = Math.max(1, Number(p[1]) || 1) * stack;
      for (let i = 0; i < copies; i++) {
        s.gears.push({ uid: nextUid++, cfgId: gid, level: 0, star: 0, stage: 0, fairyCfgId: 0, godGear: true });
      }
      converted = true;
    });
    return converted;
  }
  if (autoType === 13) {
    // 新至宝（new_artifact_tbnewartifact）：auto_id [[至宝CfgId, 数量]]
    const rows = config.table("new_artifact_tbnewartifact") || [];
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    if (!pairs.length) return false;
    if (!Array.isArray(s.artifacts)) s.artifacts = [];
    const stack = Math.max(1, Number(count) || 1);
    let converted = false;
    pairs.forEach(function (p) {
      const aid = Number(p[0]);
      const row = rows.find(function (r) { return Number(r.id) === aid; });
      if (!row) return;
      const copies = Math.max(1, Number(p[1]) || 1) * stack;
      for (let i = 0; i < copies; i++) {
        if (!s.artifacts.some(function (a) { return Number(a.cfgId) === aid; })) {
          s.artifacts.push({ cfgId: aid, star: Number(row.init_star) || 1, starStage: 0 });
        } else if (Number(row.debris_id) > 0) {
          const did = String(row.debris_id);
          s.items[did] = (Number(s.items[did]) || 0) + Math.max(1, Number(row.repeated_num) || 1);
        }
        converted = true;
      }
    });
    return converted;
  }
  if (autoType === 14) {
    // 随机弟子（自动选择候选池中的一名弟子）
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    if (!pairs.length) return false;
    if (!Array.isArray(s.apprentices)) s.apprentices = [];
    let converted = false;
    for (let i = 0; i < Math.max(1, Number(count) || 1); i++) {
      const pick = pairs[Math.floor(Math.random() * pairs.length)];
      const cid = Number(pick[0]);
      const copies = Math.max(1, Number(pick[1]) || 1);
      for (let j = 0; j < copies; j++) {
        const d = buildDiscipleFromConfig(s, cid, Number(now) || Date.now());
        if (d) { s.apprentices.push(d); converted = true; noteAutoConvertedDisciple(s, d); }
      }
    }
    return converted;
  }
  if (autoType === 17) {
    // 客卿/羁绊信物（encounter_tbencounter）：auto_id [[信物ID/cfgID, 数量]]
    const rows = config.rawTable("encounter_tbencounter") || [];
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    if (!pairs.length) return false;
    const vs = ensureVinculoMap(s);
    const stack = Math.max(1, Number(count) || 1);
    let converted = false;
    pairs.forEach(function (p) {
      const ref = Number(p[0]);
      const row = rows.find(function (r) {
        return Number(r.shard) === ref || Number(r.id) === ref || Number(r.shard) === Number(itemId);
      });
      if (!row) return;
      const vid = Number(row.id) || 0;
      if (!(vid > 0)) return;
      const key = String(vid);
      const cur = vs[key] || (vs[key] = { id: vid, lv: 1, exp: 0, active: false, fragNum: 0, cp: 0, curPassedBattleId: 0 });
      let copies = Math.max(1, Number(p[1]) || 1) * stack;
      if (!cur.active) {
        cur.active = true;
        cur.lv = Math.max(1, Number(cur.lv) || 1);
        cur.cp = Math.max(Number(cur.cp) || 0, 1000);
        copies -= 1;
      }
      if (copies > 0) cur.fragNum = (Number(cur.fragNum) || 0) + copies * Math.max(1, Number(row.shard_convert) || 1);
      converted = true;
    });
    return converted;
  }
  if (autoType === 18) {
    // 藏宝图：记入待派遣寻宝图数量。
    if (!s.cangBaoTu || typeof s.cangBaoTu !== "object") s.cangBaoTu = {};
    const stack = Math.max(1, Number(count) || 1);
    s.cangBaoTu[String(itemId)] = (Number(s.cangBaoTu[String(itemId)]) || 0) + stack;
    s.cangBaoTuCount = (Number(s.cangBaoTuCount) || 0) + stack;
    return true;
  }
  if (autoType === 20) {
    // 炼制次数：增加本命法宝剩余炼制次数。
    const f = ensureFabaoStateMini(s);
    f.refineCntLeft = Math.max(0, Number(f.refineCntLeft) || 0) + Math.max(1, Number(count) || 1);
    return true;
  }
  if (autoType === 22) {
    // 神通（newrolev2_tbroleshentong）：auto_id [[神通ID, 数量]]
    const rows = config.rawTable("newrolev2_tbroleshentong") || [];
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    if (!pairs.length) return false;
    const st = ensureShentong(s);
    const stack = Math.max(1, Number(count) || 1);
    let converted = false;
    pairs.forEach(function (p) {
      const sid = Number(p[0]);
      const row = rows.find(function (r) { return Number(r.id) === sid; });
      if (!row) return;
      let copies = Math.max(1, Number(p[1]) || 1) * stack;
      if (!st.list.some(function (x) { return Number(x.shenTongId) === sid; })) {
        st.list.push({ shenTongId: sid, level: 1 });
        copies -= 1;
      }
      if (copies > 0 && Number(row.debris_id) > 0) {
        const did = String(row.debris_id);
        s.items[did] = (Number(s.items[did]) || 0) + Math.max(1, Number(row.repeated_num) || 1) * copies;
      }
      converted = true;
    });
    return converted;
  }
  if (autoType === 23) {
    // 属性加成道具（attrGet）：auto_id [[属性ID, 数值]]
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    if (!pairs.length) return false;
    if (!s.player) return false;
    if (!s.player.extraAttrs || typeof s.player.extraAttrs !== "object") s.player.extraAttrs = {};
    const stack = Math.max(1, Number(count) || 1);
    pairs.forEach(function (p) {
      const aid = String(Number(p[0]));
      const add = (Number(p[1]) || 0) * stack;
      if (Number(aid) > 0 && add > 0) s.player.extraAttrs[aid] = (Number(s.player.extraAttrs[aid]) || 0) + add;
    });
    s.player.roleQuality = Math.max(Number(s.player.roleQuality) || 0, 1);
    return true;
  }
  if (autoType === 24) {
    // 29 职业经验书提升当前职业/仙途经验；990100 等仙门活跃积分提升仙门活跃。
    if (Number(itemId) === 29) {
      const pp = ensurePlayerPathMini(s);
      pp.exp = Math.max(0, Number(pp.exp) || 0) + Math.max(1, Number(count) || 1);
      return true;
    }
    const g = guildState(s);
    if (!g) return false;
    const na = guildNewActiveState(g);
    const add = Math.max(1, Number(count) || 1);
    na.daily = Math.max(0, (Number(na.daily) || 0) + add);
    na.weekly = Math.max(0, (Number(na.weekly) || 0) + add);
    return true;
  }
  if (autoType === 25) {
    // 职业经验/感悟（func_type 113）：增加主角修炼经验。
    const val = Math.max(1, firstNumeric(cfg.func_params, 1)) * Math.max(1, Number(count) || 1);
    addRolePillExp(s, val, 0);
    return true;
  }
  if (autoType === 26) {
    // 主角外观皮肤（show_tbshowskin）：解锁 auto_id / unlock_param 对应皮肤。
    const rows = config.rawTable("show_tbshowskin") || [];
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id : [];
    if (!pairs.length) return false;
    const sd = ensureSkinData(s);
    const ids = [];
    const addId = function (id) {
      const n = Number(id) || 0;
      if (n > 0 && ids.indexOf(n) < 0 && rows.some(function (r) { return Number(r.id) === n; })) ids.push(n);
    };
    pairs.forEach(function (p) {
      if (Array.isArray(p)) p.forEach(function (v) { addId(v); });
      else addId(p);
    });
    rows.forEach(function (r) {
      if (Array.isArray(r.unlock_param) && r.unlock_param.map(Number).indexOf(Number(itemId)) >= 0) addId(r.id);
    });
    if (!ids.length) return false;
    const stack = Math.max(1, Number(count) || 1);
    ids.forEach(function (id) {
      for (let i = 0; i < stack; i++) {
        if (sd.fairySkinIds.indexOf(id) < 0) sd.fairySkinIds.push(id);
      }
    });
    return true;
  }
  if (autoType === 27) {
    // 大典红包：在所属仙门庆典中累积待发放天赐红包并生成宝箱。
    const g = guildState(s);
    if (!g) return false;
    if (!g.celebration || typeof g.celebration !== "object") g.celebration = {};
    if (!g.celebration.chest || typeof g.celebration.chest !== "object") g.celebration.chest = {};
    const ch = g.celebration.chest;
    if (!Array.isArray(ch.chests)) ch.chests = [];
    if (!Array.isArray(ch.claims)) ch.claims = [];
    if (!Array.isArray(ch.generatedWaves)) ch.generatedWaves = [];
    if (!ch.likes || typeof ch.likes !== "object") ch.likes = {};
    if (!ch.likedBy || typeof ch.likedBy !== "object") ch.likedBy = {};
    if (!Number(ch.nextChestId)) ch.nextChestId = 1;
    const addWaves = Math.max(1, Number(count) || 1);
    ch.pendingRedPackets = Math.max(0, Number(ch.pendingRedPackets) || 0) + addWaves;
    const waveRows = config.rawTable("guild_fest_tbguildfestchestwave") || [];
    const cfgId = Number((Array.isArray(cfg.auto_id) && cfg.auto_id[0] && cfg.auto_id[0][0]) || (waveRows[0] && waveRows[0].chest) || 1) || 1;
    for (let i = 0; i < addWaves; i++) {
      const chestId = Number(ch.nextChestId) || 1;
      ch.nextChestId = chestId + 1;
      ch.chests.push({
        ChestId: chestId,
        OwnerRoleId: s.player.roleId,
        CfgId: cfgId,
        GrantTimeMs: Number(now) || Date.now(),
        LikeCount: 0,
        IsPaid: false,
        Target: 0,
        MapPosX: (chestId * 7) % 100,
        MapPosY: (chestId * 13) % 100
      });
    }
    return true;
  }
  if (autoType === 29) {
    // 仙宠踪迹线索（pet_tbpetclue）：auto_id [[线索ID, 数量]]，并补入对应线索任务。
    const rows = config.rawTable("pet_tbpetclue") || [];
    const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
    if (!pairs.length) return false;
    if (!s.petClues || typeof s.petClues !== "object") s.petClues = {};
    const stack = Math.max(1, Number(count) || 1);
    let converted = false;
    pairs.forEach(function (p) {
      const cid = Number(p[0]);
      const row = rows.find(function (r) { return Number(r.id) === cid || Number(r.task_id) === cid; });
      if (!row) return;
      const key = String(Number(row.id));
      const cur = s.petClues[key] || { clueId: Number(row.id), taskId: Number(row.task_id) || 0, count: 0 };
      cur.count = (Number(cur.count) || 0) + Math.max(1, Number(p[1]) || 1) * stack;
      s.petClues[key] = cur;
      const tid = Number(row.task_id) || 0;
      if (tid > 0 && Array.isArray(s.tasks) && !s.tasks.some(function (t) { return Number(t.taskId) === tid; })) {
        s.tasks.push({ taskId: tid, progress: 0, status: 0, createTime: Number(now) || Date.now(), expiredTime: 0, order: 720 + s.tasks.length });
      }
      converted = true;
    });
    return converted;
  }
  if (autoType !== 2 && autoType !== 4 && autoType !== 19 && autoType !== 21) return false;
  const pairs = Array.isArray(cfg.auto_id) ? cfg.auto_id.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0; }) : [];
  if (!pairs.length) return false;
  if (autoType === 2) {
    // Fairy item (e.g. 81000/82000): converts into an owned fairy (TbFairy id).
    let converted = false;
    pairs.forEach(function (p) {
      const fid = Number(p[0]);
      if (fairyCfgById(fid)) {
        if (addFairyFromConfig(s, fid, count)) converted = true;
      }
    });
    return converted;
  }
  if (!Array.isArray(s.apprentices)) s.apprentices = [];
  const cfgIds = [];
  if (autoType === 21) {
    for (let i = 0; i < count; i++) {
      const pick = pairs[Math.floor(Math.random() * pairs.length)];
      const copies = Math.max(1, Number(pick[1]) || 1);
      for (let j = 0; j < copies; j++) cfgIds.push(Number(pick[0]));
    }
  } else {
    pairs.forEach(function (p) {
      const cid = Number(p[0]);
      const copies = Math.max(1, Number(p[1]) || 1) * count;
      for (let j = 0; j < copies; j++) cfgIds.push(cid);
    });
  }
  let converted = false;
  cfgIds.forEach(function (cid) {
    const d = buildDiscipleFromConfig(s, cid, now || Date.now());
    if (d) { s.apprentices.push(d); converted = true; noteAutoConvertedDisciple(s, d); }
  });
  return converted;
}

function addItem(s, itemId, count) {
  if (!(Number(count) > 0)) return;
  if (tryAutoConvertItem(s, itemId, Number(count), Date.now())) return;
  // 建造队列等特权道具（func_type=24，如 27/48/49）描述为“获得后立即激活新的建筑队列权限”：
  // 入包时同步激活对应特权卡，避免只堆进背包而 building_queue 属性不变。
  buildQueue.activateFromItem(s, Number(itemId), Number(count), config, Date.now());
  const key = String(itemId);
  s.items[key] = (Number(s.items[key]) || 0) + count;
}

// Repair disciples created before Realm was treated as a TbDiscipleJingjie id
// (e.g. realm clamped to 33), missing Attrs/DeathTime, or missing model/name
// profile fields (Outward/NameID) for generic type=2 disciples.
function repairApprentices(s) {
  let changed = false;
  const lists = [s.apprentices || [], s.buildingApprentices || []];
  lists.forEach(function (list) {
    list.forEach(function (a) {
      const row = discipleConfigById(a.configId);
      if (!row) return;
      const initRealm = Number(row.jingjie_initial) || 1001;
      if (!(Number(a.realm) >= 1000)) { a.realm = initRealm; changed = true; }
      if (!Array.isArray(a.attrs) || !a.attrs.length) {
        const rebuilt = buildDiscipleFromConfig(s, row.id, a.createTime || Date.now());
        if (rebuilt) { a.attrs = rebuilt.attrs; a.lingGen = rebuilt.lingGen; changed = true; }
      }
      const fixedLingGen = repairLegacyLingGenPoolId(a, row);
      if (Number(a.lingGen) !== fixedLingGen) { a.lingGen = fixedLingGen; changed = true; }
      if (!(Number(a.deathTime) > 0)) {
        const tconst = config.table("constant_tbconstant");
        const constRow = Array.isArray(tconst) ? tconst[0] : tconst;
        const timeRatio = Number(constRow && constRow.disciple_time_ratio) || 60;
        const age = Number(a.age) || 18;
        const lifetime = Number(a.lifetime) || firstNumeric(row.lifetime, 100);
        a.deathTime = (Number(a.createTime) || Date.now()) + Math.max(1, lifetime - age) * 60 * timeRatio * 1000;
        changed = true;
      }
      const outward = effectiveDiscipleOutward(a, row);
      if (Number(a.outward) !== outward) { a.outward = outward; changed = true; }
      const nameId = effectiveDiscipleNameId(a, row);
      if (Number(a.nameId) !== nameId) { a.nameId = nameId; changed = true; }
    });
  });
  if (sanitizeRecruitPoolDuplicates(s)) changed = true;
  return changed;
}

// Convert legacy inventory rewards that were stored before auto_type handling
// existed (e.g. 灵池's 11107/11109 disciple items) on login.
function autoConvertPendingItems(s) {
  if (!s.items || typeof s.items !== "object") return false;
  let changed = false;
  Object.keys(s.items).forEach(function (k) {
    const n = Number(s.items[k]) || 0;
    if (n <= 0) return;
    if (tryAutoConvertItem(s, Number(k), n, Date.now())) {
      delete s.items[k];
      changed = true;
    }
  });
  return changed;
}

// ---- item use / auto conversion helpers ----
function ensureItemSutraState(s) {
  if (!s.sutra || typeof s.sutra !== "object") s.sutra = {};
  const st = s.sutra;
  if (!Array.isArray(st.list)) st.list = [{ id: 821001, starLvl: 1 }];
  if (!Array.isArray(st.books)) st.books = [{ bookId: 201, lvl: 1 }];
  if (!Array.isArray(st.wears)) st.wears = [];
  if (!Array.isArray(st.lotterys)) st.lotterys = [];
  if (!st.lotteryInfo || typeof st.lotteryInfo !== "object") st.lotteryInfo = { level: 1, levelCount: 0, totalCount: 0 };
  if (!Array.isArray(st.slots)) st.slots = [1];
  if (!st.claimedDebris || typeof st.claimedDebris !== "object") st.claimedDebris = {};
  return st;
}

function ensureItemTreasureData(s) {
  if (!s.treasureData || typeof s.treasureData !== "object") s.treasureData = {};
  const t = s.treasureData;
  if (!t.list || typeof t.list !== "object") t.list = {};
  if (!t.books || typeof t.books !== "object") t.books = {};
  return t;
}

function ensureVinculoMap(s) {
  if (!s.vinculo || typeof s.vinculo !== "object") s.vinculo = {};
  if (!s.vinculo.map || typeof s.vinculo.map !== "object") s.vinculo.map = {};
  return s.vinculo.map;
}

function ensurePlayerPathMini(s) {
  if (!s.playerPath || typeof s.playerPath !== "object") s.playerPath = {};
  const pp = s.playerPath;
  if (!(Number(pp.curPathId) > 0)) pp.curPathId = 1;
  if (!(Number(pp.level) > 0)) pp.level = 1;
  if (!Number.isFinite(Number(pp.exp))) pp.exp = 0;
  if (!Number.isFinite(Number(pp.curTalentPoint))) pp.curTalentPoint = 5;
  if (!Number.isFinite(Number(pp.maxTalentPoint))) pp.maxTalentPoint = 5;
  if (!pp.talentTrees || typeof pp.talentTrees !== "object") pp.talentTrees = {};
  return pp;
}

function ensureFabaoStateMini(s) {
  if (!s.fabao || typeof s.fabao !== "object") s.fabao = {};
  const f = s.fabao;
  if (!(Number(f.cfgId) > 0) || Number(f.cfgId) <= 1) f.cfgId = 100001;
  if (f.schedule === undefined || f.schedule === null || f.schedule === "" || !Number.isFinite(Number(f.schedule))) f.schedule = 0;
  else f.schedule = Number(f.schedule);
  if (!Number.isFinite(Number(f.skinInUse))) f.skinInUse = 0;
  if (!Number.isFinite(Number(f.refineCntLeft))) f.refineCntLeft = 0;
  if (!Array.isArray(f.diamonds)) f.diamonds = [];
  if (!f.skins || typeof f.skins !== "object") f.skins = {};
  if (!Array.isArray(f.selectedDiamonds)) f.selectedDiamonds = [];
  return f;
}

function ensureSkinData(s) {
  if (!s.skinData || typeof s.skinData !== "object") s.skinData = {};
  const d = s.skinData;
  if (!d.owned || typeof d.owned !== "object") d.owned = {};
  if (!Array.isArray(d.effectSkinIds)) d.effectSkinIds = [];
  if (!Array.isArray(d.fairySkinIds)) d.fairySkinIds = [];
  if (!Array.isArray(d.emojiIds)) d.emojiIds = [];
  if (!d.museum || typeof d.museum !== "object") d.museum = {};
  if (!Array.isArray(d.museum.claimed)) d.museum.claimed = [];
  return d;
}

function addRolePillExp(s, expGain, breakGain) {
  if (!s || !s.player) return;
  const p = s.player;
  if (!Number.isFinite(Number(p.exp))) p.exp = 0;
  if (!Number.isFinite(Number(p.realmExp))) p.realmExp = 0;
  if (!Number.isFinite(Number(p.pillBonus))) p.pillBonus = 0;
  p.exp = Number(p.exp) + (Number(expGain) || 0);
  p.realmExp = Number(p.realmExp) + (Number(expGain) || 0);
  p.pillBonus = Number(p.pillBonus) + (Number(breakGain) || 0);
}

let itemGiftCache = null;
function giftCfgById(itemId) {
  if (!itemGiftCache) {
    itemGiftCache = new Map();
    (config.rawTable("item_tbgift") || []).forEach(function (r) {
      itemGiftCache.set(Number(r.id), r);
    });
  }
  return itemGiftCache.get(Number(itemId)) || null;
}

let itemNewRewardCache = null;
function newRewardRowById(rewardId) {
  if (!itemNewRewardCache) {
    itemNewRewardCache = new Map();
    (config.table("reward_tbnewreward") || []).forEach(function (r) {
      itemNewRewardCache.set(Number(r.id), r);
    });
  }
  return itemNewRewardCache.get(Number(rewardId)) || null;
}

function parsePairRewards(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  if (raw.length && Array.isArray(raw[0])) {
    raw.forEach(function (p) {
      if (Array.isArray(p) && Number(p[0]) > 0 && Number(p[1]) > 0) {
        out.push({ ItemId: Number(p[0]), ItemNum: Number(p[1]) });
      }
    });
  } else {
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const id = Number(raw[i]);
      const n = Number(raw[i + 1]);
      if (id > 0 && n > 0) out.push({ ItemId: id, ItemNum: n });
    }
  }
  return out;
}

function parseRandomBoxRewards(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  raw.forEach(function (entry) {
    if (Array.isArray(entry)) {
      if (Number(entry[0]) > 0 && Number(entry[1]) > 0) out.push({ ItemId: Number(entry[0]), ItemNum: Number(entry[1]) });
    } else if (entry && typeof entry === "object") {
      const id = Number(entry.item_id != null ? entry.item_id : entry.ItemId);
      const n = Number(entry.count != null ? entry.count : entry.ItemNum);
      if (id > 0 && n > 0) out.push({ ItemId: id, ItemNum: n });
    }
  });
  return out;
}

function rollNewRewardRow(row) {
  if (!row) return null;
  const pairs = parsePairRewards(row.item_id);
  if (!pairs.length) return null;
  const weights = Array.isArray(row.weight) ? row.weight.map(Number) : [];
  let chosen = pairs[0];
  if (weights.length >= pairs.length) {
    let total = 0;
    for (let i = 0; i < pairs.length; i++) total += Math.max(0, weights[i] || 0);
    if (total > 0) {
      let r = Math.random() * total;
      for (let i = 0; i < pairs.length; i++) {
        r -= Math.max(0, weights[i] || 0);
        if (r <= 0) { chosen = pairs[i]; break; }
      }
    }
  }
  return chosen;
}

function normalizeSelectMap(raw) {
  const out = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    raw.forEach(function (it) {
      if (Array.isArray(it)) {
        const id = Number(it[0]) || 0;
        const n = Number(it[1]) || 0;
        if (id > 0 && n > 0) out[String(id)] = (out[String(id)] || 0) + n;
      } else if (it && typeof it === "object") {
        const id = Number(it.ItemId != null ? it.ItemId : (it.Key != null ? it.Key : it.id)) || 0;
        const n = Number(it.Count != null ? it.Count : (it.Value != null ? it.Value : it.val)) || 0;
        if (id > 0 && n > 0) out[String(id)] = (out[String(id)] || 0) + n;
      }
    });
  } else if (typeof raw === "object") {
    Object.keys(raw).forEach(function (k) {
      const id = Number(k) || 0;
      const n = Number(raw[k]) || 0;
      if (id > 0 && n > 0) out[String(id)] = (out[String(id)] || 0) + n;
    });
  }
  return out;
}

function applySpeedupToTimers(s, funcType, totalMs, now) {
  let remain = Math.max(0, Number(totalMs) || 0);
  if (!(remain > 0)) return false;
  const tryReduce = function (getEnd, setEnd) {
    if (!(remain > 0)) return;
    const end = Number(getEnd()) || 0;
    if (!(end > now)) return;
    const used = Math.min(end - now, remain);
    setEnd(Math.max(now, end - used));
    remain -= used;
  };
  if (funcType === 801 || funcType === 8) {
    (s.buildings || []).forEach(function (b) {
      tryReduce(function () { return b.upgradeEnd; }, function (v) { b.upgradeEnd = v; });
    });
  }
  if (funcType === 802 || funcType === 8) {
    const tech = s.technology && s.technology.nodes ? s.technology.nodes : null;
    if (tech) {
      Object.keys(tech).forEach(function (k) {
        const rec = tech[k];
        if (rec && Number(rec.status) === 2 && Number(rec.endTime) > now) {
          tryReduce(function () { return rec.endTime; }, function (v) { rec.endTime = v; });
        }
      });
    }
  }
  if (funcType === 803 || funcType === 8) {
    const h = hospitalState(s);
    tryReduce(function () { return h.endTime; }, function (v) { h.endTime = v; });
  }
  if (funcType === 804 || funcType === 8) {
    if (s.soldierTrain && typeof s.soldierTrain === "object") {
      Object.keys(s.soldierTrain).forEach(function (k) {
        const rec = s.soldierTrain[k];
        if (rec && Number(rec.endTime) > now) {
          tryReduce(function () { return rec.endTime; }, function (v) { rec.endTime = v; });
        }
      });
    }
  }
  if (funcType === 8 && s.slg && Array.isArray(s.slg.armies)) {
    s.slg.armies.forEach(function (a) {
      if (a && a.state === "return" && Number(a.returnEndAt) > now) {
        tryReduce(function () { return a.returnEndAt; }, function (v) { a.returnEndAt = v; });
      }
    });
  }
  if (remain > 0) {
    if (!s.counters || typeof s.counters !== "object") s.counters = {};
    s.counters.speedUpBankMs = (Number(s.counters.speedUpBankMs) || 0) + remain;
  }
  return true;
}

function applyItemUse(s, itemId, rawCount, rawSelectItems, now) {
  const ts = Number(now) || Date.now();
  const fail = { ok: false, consumed: 0, rewards: [], privilegeChanged: false, changed: false };
  const cfg = itemConfigById(itemId);
  if (!cfg) return fail;
  const funcType = Number(cfg.func_type) || 0;
  const autoType = Number(cfg.auto_type) || 0;
  if (!(funcType > 0 || autoType > 0)) return fail;
  const key = String(itemId);
  const have = Number(s.items[key]) || 0;
  const select = normalizeSelectMap(rawSelectItems);
  const gift = giftCfgById(itemId);
  const levelRows = levelGiftRowsByItem(itemId) || [];
  const diyOpts = gift && Array.isArray(gift.diy_box) ? gift.diy_box.filter(function (p) { return Array.isArray(p) && Number(p[0]) > 0 && Number(p[1]) > 0; }) : [];
  const hasRandom = !!(gift && Array.isArray(gift.random_box) && gift.random_box.length);
  const isDiyBox = diyOpts.length > 0 && !hasRandom;
  let count = Math.floor(Number(rawCount) || 0);
  if (isDiyBox && !(count > 0)) {
    let selTotal = 0;
    Object.keys(select).forEach(function (k) { selTotal += Math.max(0, Math.floor(Number(select[k]) || 0)); });
    count = Math.max(1, selTotal);
  }
  if (!(count > 0) || have < count) return fail;
  s.items[key] = have - count;
  if (!s.items[key]) delete s.items[key];
  const rewards = [];
  const restore = function () {
    s.items[key] = (Number(s.items[key]) || 0) + count;
  };
  const addReward = function (id, n) {
    id = Number(id) || 0;
    n = Number(n) || 0;
    if (!(id > 0) || !(n > 0)) return;
    addItem(s, id, n);
    const hit = rewards.find(function (it) { return Number(it.ItemId) === id; });
    if (hit) hit.ItemNum += n;
    else rewards.push({ ItemId: id, ItemNum: n });
  };
  let applied = false;
  let privilegeChanged = false;
  const params = Array.isArray(cfg.func_params) ? cfg.func_params : [];

  // 1) auto_type items convert into their target system / currency / gear / skin.
  if (autoType > 0) {
    if (tryAutoConvertItem(s, itemId, count, ts)) applied = true;
  }

  // 2) gift / diy box / random box / level gift (func_type 9 及配置表礼包).
  if (!applied && (funcType === 9 || gift || levelRows.length)) {
    if (levelRows.length) {
      const lv = buildingLevel(s, 1001) || 1;
      let row = levelRows.find(function (r) { return Number(r.condition_type || 1) === 1 && Number(r.parameter) === lv; });
      if (!row) {
        const lower = levelRows.filter(function (r) { return Number(r.condition_type || 1) === 1 && Number(r.parameter) <= lv; })
          .sort(function (a, b) { return Number(b.parameter) - Number(a.parameter); });
        row = lower[0] || null;
      }
      if (row) {
        parsePairRewards(row.reward).forEach(function (p) { addReward(p.ItemId, p.ItemNum * count); });
        if (!rewards.length && Number(row.reward_reward_id) > 0) {
          const rr = newRewardRowById(row.reward_reward_id);
          if (rr) parsePairRewards(rr.item_id).forEach(function (p) { addReward(p.ItemId, p.ItemNum * count); });
        }
        if (rewards.length) applied = true;
      }
    } else if (gift) {
      const boxes = count;
      const fixed = parseRandomBoxRewards(gift.random_box);
      const rewardId = Number(gift.surelyReward_reward_id) || 0;
      const qk = Number(cfg.quick_kind) || 0;
      if (diyOpts.length) {
        const optMap = {};
        diyOpts.forEach(function (p) { optMap[String(Number(p[0]))] = Math.max(1, Number(p[1]) || 1); });
        const chosen = {};
        let valid = true;
        Object.keys(select).forEach(function (k) {
          const id = Number(k) || 0;
          const val = Math.max(0, Math.floor(Number(select[k]) || 0));
          if (!(val > 0)) return;
          if (!optMap[String(id)]) { valid = false; return; }
          chosen[String(id)] = (chosen[String(id)] || 0) + val;
        });
        if (valid) {
          let selTotal = 0;
          Object.keys(chosen).forEach(function (k) { selTotal += chosen[k]; });
          if (selTotal > boxes) valid = false;
          if (valid) {
            if (selTotal < boxes) {
              const firstId = String(Number(diyOpts[0][0]));
              chosen[firstId] = (chosen[firstId] || 0) + (boxes - selTotal);
            }
            Object.keys(chosen).forEach(function (k) {
              const per = optMap[String(Number(k))] || 1;
              addReward(Number(k), per * chosen[String(k)]);
            });
            if (rewards.length) applied = true;
          }
        }
      } else if ((qk === 4 || (qk !== 5 && fixed.length && rewardId > 0)) && rewardId > 0) {
        const rr = newRewardRowById(rewardId);
        if (rr) {
          for (let i = 0; i < boxes; i++) {
            const pick = rollNewRewardRow(rr);
            if (pick) addReward(pick.ItemId, pick.ItemNum);
          }
          if (rewards.length) applied = true;
        }
      }
      if (!applied && rewardId > 0 && !fixed.length) {
        const rr = newRewardRowById(rewardId);
        if (rr) {
          for (let i = 0; i < boxes; i++) {
            const pick = rollNewRewardRow(rr);
            if (pick) addReward(pick.ItemId, pick.ItemNum);
          }
          if (rewards.length) applied = true;
        }
      }
      if (!applied && fixed.length) {
        const randomMode = qk === 4 || (qk !== 5 && qk !== 0 && rewardId > 0);
        if (randomMode) {
          for (let i = 0; i < boxes; i++) {
            const pick = fixed[Math.floor(Math.random() * fixed.length)];
            addReward(pick.ItemId, pick.ItemNum);
          }
          if (rewards.length) applied = true;
        } else {
          fixed.forEach(function (p) { addReward(p.ItemId, p.ItemNum * boxes); });
          if (rewards.length) applied = true;
        }
      }
    }
  }

  // 3) speedup items (通用加速 / 建筑 / 功法 / 治疗 / 士兵训练).
  if (!applied && (funcType === 8 || funcType === 801 || funcType === 802 || funcType === 803 || funcType === 804)) {
    const per = speedupItemDurationMs(itemId) || ((Number(params[0]) || 0) * 1000);
    if (per > 0) {
      const totalMs = per * count;
      applySpeedupToTimers(s, funcType, totalMs, ts);
      progressTrack.trackSpeedUpMs(s, totalMs);
      applied = true;
    }
  }

  // 4) privilege / queue activation cards.
  if (!applied && funcType === 24) {
    const act = buildQueue.activateFromItem(s, itemId, count, config, ts);
    privilegeChanged = !!(act && act.changed);
    if (act && (act.cardId > 0 || act.changed)) applied = true;
  }

  // 5) 修为丹 / 真元丹 / 突破丹 / 悟道果.
  if (!applied && (funcType === 100 || funcType === 106 || funcType === 113)) {
    const val = Math.max(1, firstNumeric(params, funcType === 113 ? 1 : 10)) * count;
    addRolePillExp(s, val, 0);
    applied = true;
  }
  if (!applied && (funcType === 101 || funcType === 107)) {
    const val = Math.max(1, firstNumeric(params, 200)) * count;
    addRolePillExp(s, 0, val);
    applied = true;
  }

  // 6) 1小时资源产出箱.
  if (!applied && funcType === 11) {
    let granted = false;
    (s.buildings || []).forEach(function (b) {
      const sys = config.buildingSystem(b.id);
      const proId = Number(sys && sys.pro_id) || 0;
      if (!(proId > 0)) return;
      const lv = Math.max(1, Number(b.level) || 1);
      addReward(proId, 50 * lv * 12 * count);
      granted = true;
    });
    if (!granted) {
      addReward(3, 600 * count);
      addReward(4, 600 * count);
      addReward(6, 300 * count);
    }
    if (rewards.length) applied = true;
  }

  // 7) GvG 城防护盾道具.
  if (!applied && funcType === 17) {
    const sec = Math.max(1, firstNumeric(params, 3600)) * count;
    const slg = ensureSlg(s);
    slg.protectionEnd = Math.max(ts, Number(slg.protectionEnd) || 0) + sec * 1000;
    if (!Array.isArray(slg.shieldChangeLogs)) slg.shieldChangeLogs = [];
    slg.shieldChangeLogs.push({
      GuildId: s.guild ? Number(s.guild.id) || 0 : 0,
      Ms: ts,
      MapPoint1: { X: Number(slg.x) || 15, Y: Number(slg.y) || 15, Vwid: Number(slg.worldId) || 1 },
      R1: Math.max(1, Math.round(sec / 3600)),
      MapPoint2: { X: Number(slg.homeX) || Number(slg.x) || 15, Y: Number(slg.homeY) || Number(slg.y) || 15, Vwid: Number(slg.worldId) || 1 },
      R2: 1
    });
    if (slg.shieldChangeLogs.length > 100) slg.shieldChangeLogs = slg.shieldChangeLogs.slice(-100);
    applied = true;
  }

  // 8) 玄冰聚道丹（S2 寒冷抗性经验）.
  if (!applied && funcType === 112) {
    const add = Math.max(1, firstNumeric(params, 100)) * count;
    if (!s.cross || typeof s.cross !== "object") s.cross = {};
    if (!s.cross.finalPreAct || typeof s.cross.finalPreAct !== "object") s.cross.finalPreAct = {};
    const st = s.cross.finalPreAct;
    if (!Number.isFinite(Number(st.coldResistExp))) {
      const days = Math.max(1, Number(s.counters && s.counters.loginDays) || 1);
      st.coldResistExp = Math.max(10, days * 10);
    }
    st.coldResistExp = Math.max(0, Number(st.coldResistExp) || 0) + add;
    applied = true;
  }

  // 9) 宗门灵气.
  if (!applied && funcType === 43) {
    const g = guildState(s);
    if (g) {
      g.spiritPoolExp = Math.max(0, (Number(g.spiritPoolExp) || 0) + Math.max(1, firstNumeric(params, 10)) * count);
      applied = true;
    }
  }

  // 10) 寻仙石（堪舆遗冢任务）.
  if (!applied && funcType === 44) {
    const r = ensureRadar(s, ts);
    const param = firstNumeric(params, 80101) || 80101;
    const row = radarTaskRow(param);
    r.tasks.push({
      persistId: r.nextPersistId++,
      taskId: param,
      type: row ? (Number(row.type) || 0) : 0,
      startTs: ts,
      endTs: ts + Math.max(60000, row ? (Number(row.save_time) || 6 * 3600 * 1000) : 6 * 3600 * 1000),
      status: 0,
      x: 0,
      y: 0,
      energyCost: 0
    });
    applied = true;
  }

  // 11) 凌虚石（仙友阵营激活）.
  if (!applied && funcType === 49) {
    const fairyId = firstNumeric(params, 0);
    const camp = Number(params[1]) || 1;
    const f = (s.fairies || []).find(function (x) { return Number(x.cfgId) === Number(fairyId); });
    if (f) {
      const campRows = config.rawTable("show_tbshowcamp") || [];
      const match = campRows.find(function (r) { return Number(r.fairy) === Number(fairyId) && Number(r.unlock_item) === Number(itemId); });
      const targetCamp = match ? Number(match.camp) : camp;
      f.camp = targetCamp;
      if (!s.fairyUnlockedCamps || typeof s.fairyUnlockedCamps !== "object") s.fairyUnlockedCamps = {};
      s.fairyUnlockedCamps[String(targetCamp)] = true;
      applied = true;
    }
  }

  // 12) 宗主品质提升 / 仙门活跃积分.
  if (!applied && funcType === 50) {
    if (s.player) {
      s.player.roleQuality = Math.max(Number(s.player.roleQuality) || 0, 1);
      applied = true;
    }
  }
  if (!applied && funcType === 51) {
    const g = guildState(s);
    if (g) {
      const na = guildNewActiveState(g);
      const add = Math.max(1, Number(count) || 1);
      na.daily = Math.max(0, (Number(na.daily) || 0) + add);
      na.weekly = Math.max(0, (Number(na.weekly) || 0) + add);
      applied = true;
    }
  }

  // 13) 龙宫探宝双倍 / 聊天表情 / 外观道具 / 轮回珠.
  if (!applied && funcType === 805) {
    s.treasureHuntDoubleCount = Math.max(0, (Number(s.treasureHuntDoubleCount) || 0) + count);
    s.treasureHuntMultiple = Math.max(1, Number(s.treasureHuntMultiple) || 1) * Math.pow(2, count);
    applied = true;
  }
  if (!applied && funcType === 807) {
    const sd = ensureSkinData(s);
    const param = firstNumeric(params, 0);
    if (!s.chatEmojis || typeof s.chatEmojis !== "object") s.chatEmojis = {};
    const emKey = String(param || itemId);
    for (let i = 0; i < count; i++) {
      if (!s.chatEmojis[emKey] && (sd.emojiIds.indexOf(param) < 0)) {
        s.chatEmojis[emKey] = true;
        if (param > 0) sd.emojiIds.push(param);
      } else {
        addReward(2, 500);
      }
    }
    if (s.chatEmojis[emKey] || rewards.length) applied = true;
  }
  if (!applied && funcType === 22) {
    const rows = config.rawTable("show_tbshowresource") || [];
    const row = rows.find(function (r) {
      return Array.isArray(r.itemid) && r.itemid.map(Number).indexOf(Number(itemId)) >= 0;
    });
    if (row) {
      const sd = ensureSkinData(s);
      const firstPair = Array.isArray(cfg.auto_id) && Array.isArray(cfg.auto_id[0]) ? cfg.auto_id[0] : [];
      const days = firstNumeric(firstPair, -1);
      const expire = days > 0 ? ts + days * count * 24 * 3600 * 1000 : -1;
      const cur = sd.owned[String(row.id)] || {};
      if (!cur.expireTime || Number(cur.expireTime) !== -1) {
        sd.owned[String(row.id)] = { status: Number(cur.status) === 2 ? 2 : 1, expireTime: expire };
      }
      applied = true;
    }
  }
  if (!applied && funcType === 116) {
    const add = (1000 + Math.floor(Math.random() * 24001)) * count;
    if (!s.cross || typeof s.cross !== "object") s.cross = {};
    if (!s.cross.finalPreAct || typeof s.cross.finalPreAct !== "object") s.cross.finalPreAct = {};
    const st = s.cross.finalPreAct;
    if (!Number.isFinite(Number(st.coldResistExp))) {
      const days = Math.max(1, Number(s.counters && s.counters.loginDays) || 1);
      st.coldResistExp = Math.max(10, days * 10);
    }
    st.coldResistExp = Math.max(0, Number(st.coldResistExp) || 0) + add;
    applied = true;
  }
  if (!applied && funcType === 114) {
    // S2 丹药（百工丹 / 战备丹等）：func_params [type, liandanProductId]。
    const prodId = Number(params[1]) || 0;
    const prodRows = config.rawTable("liandan_tbliandanproduct") || [];
    const row = prodRows.find(function (r) { return Number(r.id) === prodId; }) ||
      prodRows.find(function (r) { return Array.isArray(r.product) && Number(r.product[0]) === Number(itemId); });
    if (row && Array.isArray(row.effect) && row.effect.length) {
      let any = false;
      row.effect.forEach(function (eff) {
        if (!Array.isArray(eff)) return;
        const kind = Number(eff[0]) || 0;
        if (kind === 1) {
          // 立即减少所有建造队列读条时间（秒）。
          let remain = Math.max(0, Number(eff[1]) || 0) * 1000 * count;
          (s.buildings || []).forEach(function (b) {
            if (!(remain > 0)) return;
            const end = Number(b.upgradeEnd) || 0;
            if (end > ts) {
              const used = Math.min(end - ts, remain);
              b.upgradeEnd = Math.max(ts, end - used);
              remain -= used;
            }
          });
          if (remain > 0) {
            if (!s.counters || typeof s.counters !== "object") s.counters = {};
            s.counters.speedUpBankMs = (Number(s.counters.speedUpBankMs) || 0) + remain;
          }
          any = true;
        } else {
          // 战备/增益类 Buff：按 BuffId 持久化到期时间（默认 1 小时）。
          const buffId = Number(eff[1]) || 0;
          if (buffId > 0) {
            if (!s.itemBuffs || typeof s.itemBuffs !== "object") s.itemBuffs = {};
            const cur = s.itemBuffs[String(buffId)] || {};
            const base = Math.max(ts, Number(cur.expireTime) || 0);
            s.itemBuffs[String(buffId)] = {
              id: buffId,
              effectType: kind,
              value: Number(eff[2]) || 0,
              sourceItemId: itemId,
              expireTime: base + 3600 * 1000 * count
            };
            any = true;
          }
        }
      });
      if (any) applied = true;
    }
  }
  if (!applied && funcType === 666) {
    if (!s.rebirthItems || typeof s.rebirthItems !== "object") s.rebirthItems = {};
    s.rebirthItems[String(itemId)] = (Number(s.rebirthItems[String(itemId)]) || 0) + count;
    applied = true;
  }

  if (!applied) {
    restore();
    return fail;
  }
  progressTrack.trackItemSpent(s, key, count);
  return { ok: true, consumed: count, rewards: rewards, privilegeChanged: privilegeChanged, changed: true };
}

// ---- hospital / soldier upgrade shared state ----
function hospitalState(s) {
  if (!s.hospital || typeof s.hospital !== "object") s.hospital = {};
  const h = s.hospital;
  if (!Number.isFinite(Number(h.beginTime))) h.beginTime = 0;
  if (!Number.isFinite(Number(h.endTime))) h.endTime = 0;
  if (!h.healingSoldiers || typeof h.healingSoldiers !== "object") h.healingSoldiers = {};
  if (!h.storingSoldiers || typeof h.storingSoldiers !== "object") h.storingSoldiers = {};
  if (!Number.isFinite(Number(h.dailyHelpedCount))) h.dailyHelpedCount = 0;
  if (!Number.isFinite(Number(h.usedFreeHealCount))) h.usedFreeHealCount = 0;
  if (typeof h.mutualAided !== "boolean") h.mutualAided = false;
  if (!Number.isFinite(Number(h.freeHealBonus))) h.freeHealBonus = 0;
  if (!Number.isFinite(Number(h.freeHealBonusExpireMs))) h.freeHealBonusExpireMs = 0;
  return h;
}

function hospitalInfoObj(s) {
  const h = hospitalState(s);
  const clean = function (raw) {
    const out = {};
    Object.keys(raw || {}).forEach(function (k) {
      const id = Number(k) || 0;
      const v = Math.floor(Number(raw[k]) || 0);
      if (id > 0 && v > 0) out[String(id)] = v;
    });
    return out;
  };
  return {
    BeginTime: Number(h.beginTime) || 0,
    EndTime: Number(h.endTime) || 0,
    HealingSoldiers: clean(h.healingSoldiers),
    StoringSoldiers: clean(h.storingSoldiers),
    DailyHelpedCount: Number(h.dailyHelpedCount) || 0,
    UsedFreeHealCount: Number(h.usedFreeHealCount) || 0,
    MutualAided: !!h.mutualAided,
    FreeHealBonus: Number(h.freeHealBonus) || 0,
    FreeHealBonusExpireMs: Number(h.freeHealBonusExpireMs) || 0
  };
}

function hospitalNotifyFrame(s) {
  return { name: "SCNotifyPlayerHospitalInfo", obj: { HospitalInfo: hospitalInfoObj(s) } };
}

function soldierUpgradeState(s) {
  if (!s.soldierUpgrade || typeof s.soldierUpgrade !== "object") return null;
  const u = s.soldierUpgrade;
  if (!(Number(u.itemId) > 0 && Number(u.itemCount) > 0 && Number(u.destItemId) > 0)) return null;
  return u;
}

function soldierUpgradeInfoObj(s) {
  const u = soldierUpgradeState(s);
  if (!u) return { BeginTime: 0, EndTime: 0, ItemID: 0, ItemCount: 0, DestItemID: 0 };
  return {
    BeginTime: Number(u.beginTime) || 0,
    EndTime: Number(u.endTime) || 0,
    ItemID: Number(u.itemId) || 0,
    ItemCount: Number(u.itemCount) || 0,
    DestItemID: Number(u.destItemId) || 0
  };
}

function soldierUpgradeNotifyObj(s) {
  const map = {};
  if (s && s.soldierTrain && typeof s.soldierTrain === "object") {
    Object.keys(s.soldierTrain).forEach(function (k) {
      map[String(Number(k))] = soldierTrainInfoObj(Number(k), s.soldierTrain[k]);
    });
  }
  return { name: "SCNotifyUpgradeSolidersInfo", obj: { UpgradeSoliderInfo: soldierUpgradeInfoObj(s), TrainUpgradeInfos: map } };
}

function collectModuleLoginPushes(s, ctx, extraFrames) {
  const out = [];
  const pushFrame = function (label, f) {
    if (!f || !f.name || typeof f.name !== "string") return;
    if (!/^SC[A-Za-z0-9_]+$/.test(f.name)) return;
    if (proto.idByName(f.name) === null) {
      console.warn("[handlers] loginPushes " + label + " skipped unregistered frame " + f.name);
      return;
    }
    if (out.some(function (x) { return x.name === f.name; })) return;
    out.push(f);
  };
  if (Array.isArray(extraFrames)) {
    extraFrames.forEach(function (f) { pushFrame("core", f); });
  }
  const mods = [
    ["growth", typeof growth !== "undefined" ? growth : null],
    ["pve", typeof pve !== "undefined" ? pve : null],
    ["guild", typeof guild !== "undefined" ? guild : null],
    ["cross", typeof cross !== "undefined" ? cross : null],
    ["social", typeof social !== "undefined" ? social : null]
  ];
  mods.forEach(function (pair) {
    const label = pair[0];
    const mod = pair[1];
    if (!mod || typeof mod.loginPushes !== "function") return;
    try {
      const frames = mod.loginPushes(s, ctx);
      if (!Array.isArray(frames)) return;
      frames.forEach(function (f) { pushFrame(label, f); });
    } catch (e) {
      console.warn("[handlers] loginPushes " + label + " failed: " + (e && e.message ? e.message : e));
    }
  });
  return out;
}

// Make sure the mail panel always has at least one claimable mail per day, so
// "一键领取" actually pays out and the red dot can clear.
function ensureDailyMail(s, now) {
  const day = todayKey(now);
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const templates = [
    { channel: 1, mailType: 1, senderName: "仙府执事", title: "每日补给", content: "今日修行不易，特奉上补给一份。", attachments: { "3": 5000, "4": 500 } },
    { channel: 2, mailType: 2, senderName: "仙盟", title: "仙盟告示", content: "今日仙盟安好，望各位道友同心共进。", attachments: {} },
    { channel: 3, mailType: 3, senderName: "战报", title: "今日战报", content: "今日演武/狩猎战报汇总，请查阅。", attachments: { "3": 2000 } }
  ];
  // 客户端邮件面板默认打开“战报”页签，因此每个频道每天都要有真实内容，
  // 否则会是一片空白。（按频道补齐，不怕部分已被领取/删除）
  const todayChannels = {};
  (s.mails || []).forEach(function (m) {
    if (Number(m.createTime) >= dayStart.getTime() && !m.delStatus) todayChannels[Number(m.channel)] = true;
  });
  const missing = templates.filter(function (t) { return !todayChannels[t.channel]; });
  if (!missing.length) {
    s.dailyMailDay = day;
    return false;
  }
  s.dailyMailDay = day;
  let maxUid = (s.mails || []).reduce(function (a, m) { return Math.max(a, Number(m.mailUid) || 0); }, 0);
  missing.forEach(function (t) {
    maxUid += 1;
    s.mails.push({
      mailUid: maxUid,
      channel: t.channel,
      mailType: t.mailType,
      senderId: 0,
      senderName: t.senderName,
      readStatus: 0,
      attachStatus: 0,
      delStatus: 0,
      title: t.title,
      content: t.content,
      attachments: t.attachments,
      createTime: now,
      expireTime: now + 7 * 86400 * 1000
    });
  });
  return true;
}

function fairyListObj(s) {
  return (s.fairies || []).map(function (f) {
    const cfg = fairyCfgById(f.cfgId) || {};
    const sk = fairySkillMapsFor(cfg, Number(f.level) || 1);
    const bsk = fairyBattleSkillMaps(cfg, f.star, f.starStage);
    return {
      RoleId: s.player.roleId,
      CfgId: f.cfgId,
      StarNum: Math.max(0, Number(f.star) || 0),
      StarStage: Math.max(0, Number(f.starStage) || 0),
      Level: Number(f.level) || 1,
      SkillIds: sk.ids,
      SkillLvs: sk.lvs,
      BattleSkillIds: bsk.ids,
      BattleSkillLvs: bsk.lvs,
      Attrs: fairyAttrsObj(s),
      Gears: (s.gears || []).filter(function (g) {
        return Number(g.fairyCfgId) === Number(f.cfgId);
      }).map(gearObj),
      Gears3: (s.gears || []).filter(function (g) {
        return Number(g.fairyCfgId) === Number(f.cfgId);
      }).map(function (g) { return gear3ListObj({ gears: [g] })[0]; }),
      HonorLvl: Number(f.honorLvl) || 0,
      FairyRealm: {
        Id: Number(f.realm) || 1,
        Exp: Number(f.realmExp) || 0,
        TuPoPillCnt: Number(f.tuPoPillCnt) || 0,
        PillBonusRate: Number(f.pillBonusRate) || 0,
        FailBonusRate: Number(f.failBonusRate) || 0,
        FailCnt: Number(f.failCnt) || 0
      },
      FairyTalent: {
        TreeType: Number(f.talentTree) || 1,
        UsedTokens: Number(f.talentUsedTokens) || 0,
        LeftTokens: Number(f.talentLeftTokens) || 0,
        TalentNodes: (function () {
          const m = {};
          Object.keys(f.talentNodes || {}).forEach(function (k) {
            const v = f.talentNodes[k];
            m[Number(k)] = (v && typeof v === "object")
              ? { Lv: Number(v.lv) || 0, SkillId: Number(v.skillId) || 0 }
              : { Lv: Number(v) || 0, SkillId: 0 };
          });
          return m;
        })(),
        TalentCp: (Number(f.talentUsedTokens) || 0) * 1000
      },
      FairyWeapon: Number(f.weaponCfgId) > 0 ? {
        CfgId: Number(f.weaponCfgId),
        EnhLevel: Number(f.weaponEnhLevel) || 1,
        Combat: 0,
        Skill: f.weaponSkill || {},
        BattleSkill: f.weaponBattleSkill || {}
      } : {},
      CurrentSkinId: Number(f.currentSkinId) || 0,
      SkinIds: Array.isArray(f.skinIds) ? f.skinIds.map(Number) : [],
      CurrentCamp: Number(f.camp) || 0,
      Combat: playerCombatScore(s)
    };
  });
}

function fairySkillMapsFor(row, level) {
  const ids = {}, lvs = {};
  if (!row) return { ids: ids, lvs: lvs };
  const rows = config.table("character_tbfairyskill") || [];
  const best = new Map();
  rows.forEach(function (r) {
    if (Number(r.group_id) !== Number(row.skill_group)) return;
    const unlock = Number(r.unlock) || 0;
    if (unlock <= 0 || unlock > level) return;
    const loc = Number(r.skill_loc) || 0;
    const cur = best.get(loc);
    if (!cur || Number(r.level) > Number(cur.level)) best.set(loc, r);
  });
  best.forEach(function (r, loc) {
    ids[loc] = Number(r.id);
    lvs[loc] = Number(r.level);
  });
  return { ids: ids, lvs: lvs };
}

function fairyBattleSkillMaps(row, starNum, starStage) {
  const ids = {}, lvs = {};
  if (!row) return { ids: ids, lvs: lvs };
  const rows = (config.table("character_tbfairystar") || []).filter(function (r) {
    return Number(r.group_id) === Number(row.star_group);
  });
  if (!rows.length) return { ids: ids, lvs: lvs };
  const wantNum = Number(starNum) || 0;
  const wantStage = Number(starStage) || 0;
  let pick = rows.find(function (r) {
    return Number(r.star_num) === wantNum && Number(r.star_stage) === wantStage;
  });
  if (!pick) {
    // Closest row not exceeding the current star level.
    const sorted = rows.slice().sort(function (a, b) {
      return (Number(a.star_num) - Number(b.star_num)) || (Number(a.star_stage) - Number(b.star_stage));
    });
    pick = sorted[0];
    for (let i = 0; i < sorted.length; i++) {
      const r = sorted[i];
      if (Number(r.star_num) < wantNum || (Number(r.star_num) === wantNum && Number(r.star_stage) <= wantStage)) pick = r;
    }
  }
  const fields = ["normal_skill", "big_skill", "passive_skill", "passive_skill2", "passive_skill3", "small_skill", "awake_skill", "global_skill", "slg_skill"];
  let idx = 1;
  fields.forEach(function (fld) {
    const sid = Number(pick[fld]) || 0;
    if (sid > 0) {
      ids[idx] = sid;
      lvs[idx] = 1;
      idx++;
    }
  });
  return { ids: ids, lvs: lvs };
}

let showSkinIdCache = null;
function validShowSkinId(raw) {
  const id = Number(raw);
  if (!Number.isFinite(id) || id <= 0) return 0;
  if (!showSkinIdCache) {
    showSkinIdCache = new Set();
    try {
      const rows = config.rawTable("show_tbshowskin") || [];
      (Array.isArray(rows) ? rows : []).forEach(function (row) {
        const sid = Number(row && row.id);
        if (sid > 0 && row && row.image) showSkinIdCache.add(sid);
      });
    } catch (e) { showSkinIdCache = new Set(); }
  }
  return showSkinIdCache.has(id) ? id : 0;
}

function hashSeed32(text) {
  let h = 2166136261 >>> 0;
  const str = String(text || "");
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

const FIGHT_STAT_MULTIPLIERS = [1.0, 1.28, 0.86, 1.14, 0.95, 1.09, 0.92, 1.2];

// Build a FightDetailsStructV2 with deterministic per-fighter damage/hurt stats.
// The client uses FighterDetailStruct.Id (fairy CfgId), FighterId (unique),
// SkinId (0 or a valid TbShowSkin id) and Details[8]/[21000] for both the MVP
// showcase and the 输出/承伤 analysis list.
function buildFightDetailsV2(s, battleOrBundle, opts) {
  const o = opts || {};
  const src = battleOrBundle || {};
  const attacker = src.Attacker || src.attacker || {};
  const defender = src.Defender || src.defender || {};
  const seedStr = [
    String(o.reportId || src.ReportUniqueId || "battle"),
    String(o.seed || src.RandomSeed || 0),
    String(o.battleType || 0),
    String(o.stageId || 0)
  ].join("|");
  const seedHash = hashSeed32(seedStr);
  const atkCombat = Math.max(1, Number(attacker.Combat) || (s ? playerCombatScore(s) : 1000));
  const defCombat = Math.max(1, Number(defender.Combat) || 1000);
  const fightTime = Math.max(1, 8 + (seedHash % 15));
  const nowSec = Math.floor(Date.now() / 1000);

  function buildTeamDetails(team, baseCombat, teamTag, isDefender) {
    const rawList = [];
    const battleFairies = Array.isArray(team && team.BattleFairyList) ? team.BattleFairyList : [];
    battleFairies.slice(0, 8).forEach(function (entry) {
      if (entry) rawList.push({ entry: entry, fairy: entry.Fairy || entry.fairy || entry });
    });
    if (!rawList.length && !isDefender) {
      const sex = Number(s && s.player && s.player.sex) === 0 ? 0 : 1;
      const fallbackId = sex === 0 ? 82000 : 81000;
      rawList.push({
        entry: { PosId: 1, Fairy: { CfgId: fallbackId, Combat: baseCombat, CurrentSkinId: 0 } },
        fairy: { CfgId: fallbackId, Combat: baseCombat, CurrentSkinId: 0 }
      });
    }
    if (!rawList.length && isDefender) {
      const groupId = Number(o.monsterGroupId || src.MonsterGroupId || 0);
      let mids = [];
      if (groupId > 0) {
        try {
          const groups = config.rawTable("monster_tbmonstergroup") || [];
          const groupRow = (Array.isArray(groups) ? groups : []).find(function (g) {
            return Number(g && (g.groupId !== undefined ? g.groupId : g.id)) === groupId;
          });
          if (groupRow && Array.isArray(groupRow.monsterId)) mids = groupRow.monsterId.slice(0, 5);
          else if (groupRow && Number(groupRow.monsterId) > 0) mids = [Number(groupRow.monsterId)];
        } catch (e) { mids = []; }
      }
      if (!mids.length) mids = [81000];
      mids.forEach(function (mid, idx) {
        const fid = Number(mid) || 81000;
        const power = Math.max(1, Math.round(baseCombat / Math.max(1, mids.length)));
        rawList.push({
          entry: { PosId: idx + 1, Fairy: { CfgId: fid, Combat: power, CurrentSkinId: 0 } },
          fairy: { CfgId: fid, Combat: power, CurrentSkinId: 0 }
        });
      });
    }
    const powers = rawList.map(function (item) {
      const f = item.fairy || {};
      return Math.max(1, Number(f.Combat) || Number(item.entry && item.entry.Combat) || Math.round(baseCombat / Math.max(1, rawList.length)));
    });
    const avgPower = powers.reduce(function (a, b) { return a + b; }, 0) / Math.max(1, powers.length);
    const base = isDefender
      ? Math.max(1000, Math.round(defCombat * 0.08 + atkCombat * 2))
      : Math.max(1000, Math.round(atkCombat * 4 + defCombat * 0.08));
    const rot = seedHash % FIGHT_STAT_MULTIPLIERS.length;
    const fairysDetail = rawList.map(function (item, idx) {
      const f = item.fairy || {};
      const entry = item.entry || {};
      let cfgId = Number(f.CfgId !== undefined ? f.CfgId : (entry.Id !== undefined ? entry.Id : f.cfgId));
      if (!(cfgId > 0)) cfgId = Number(entry.Fairy && entry.Fairy.CfgId) || (isDefender ? 81000 : (Number(s && s.player && s.player.sex) === 0 ? 82000 : 81000));
      const pos = Number(entry.PosId || entry.PosIndex || f.PosIndex) || (idx + 1);
      const skinRaw = (f.CurrentSkinId !== undefined) ? f.CurrentSkinId : ((f.currentSkinId !== undefined) ? f.currentSkinId : entry.SkinId);
      const skinId = validShowSkinId(skinRaw);
      const mult = FIGHT_STAT_MULTIPLIERS[(idx + rot) % FIGHT_STAT_MULTIPLIERS.length];
      const unit = (hashSeed32(seedStr + "|" + teamTag + "|" + idx + "|" + cfgId) % 100000) / 100000;
      const powerScale = 0.78 + 0.44 * (powers[idx] / Math.max(1, avgPower));
      let dmg = Math.max(120, Math.round(base * mult * powerScale * (0.94 + unit * 0.12))) + idx;
      if (!Number.isFinite(dmg) || dmg <= 0) dmg = 120 + idx;
      const hurtUnit = (hashSeed32(seedStr + "|" + teamTag + "|hurt|" + idx + "|" + cfgId) % 100000) / 100000;
      let hurt = Math.max(80, Math.round(dmg * (0.36 + hurtUnit * 0.32)));
      if (!Number.isFinite(hurt) || hurt <= 0) hurt = 80 + idx;
      return {
        Id: cfgId,
        FighterId: (isDefender ? 200000 : 100000) + idx + 1,
        PosIndex: pos,
        SkinId: skinId,
        Details: { "8": dmg, "21000": hurt }
      };
    });
    fairysDetail.forEach(function (fd, idx) {
      for (let j = 0; j < idx; j++) {
        if (Number(fairysDetail[j].Details["8"]) === Number(fd.Details["8"])) {
          fd.Details["8"] = Number(fd.Details["8"]) + (idx - j) * 37;
        }
      }
    });
    function buildExtraDetails(list, tag, idBase) {
      if (!Array.isArray(list)) return [];
      const out = [];
      list.slice(0, 5).forEach(function (entry, idx) {
        const holder = entry && (entry.Fabao || entry.Artifact || entry.Fairy || entry);
        const id = Number((holder && (holder.CfgId !== undefined ? holder.CfgId : holder.FabaoId)) || (entry && (entry.FabaoId || entry.Id)) || 0);
        if (!(id > 0)) return;
        const unit = (hashSeed32(seedStr + "|" + teamTag + "|" + tag + "|" + idx + "|" + id) % 100000) / 100000;
        const dmg = Math.max(100, Math.round(base * 0.22 * (0.8 + unit * 0.4))) + idx;
        const hurt = Math.max(60, Math.round(dmg * (0.32 + unit * 0.2)));
        out.push({
          Id: id,
          FighterId: idBase + idx + 1,
          PosIndex: Number(entry.PosId || entry.PosIndex) || (idx + 1),
          SkinId: validShowSkinId(holder && holder.SkinId),
          Details: { "8": dmg, "21000": hurt }
        });
      });
      return out;
    }
    const faBaosDetail = buildExtraDetails(team && team.BattleFabaoList, "fabao", isDefender ? 220000 : 120000);
    const sutraDetail = buildExtraDetails(team && team.BattleArtifactList, "sutra", isDefender ? 230000 : 130000);
    const totalDamage = fairysDetail.concat(faBaosDetail, sutraDetail).reduce(function (sum, fd) {
      return sum + (Number(fd.Details && fd.Details["8"]) || 0);
    }, 0);
    return {
      FairysDetail: fairysDetail,
      FaBaosDetail: faBaosDetail,
      SutraDetail: sutraDetail,
      totalDamage: Math.max(1, totalDamage),
      fightTs: nowSec
    };
  }

  const attackerDetails = buildTeamDetails(attacker, atkCombat, "atk", false);
  const defenderDetails = buildTeamDetails(defender, defCombat, "def", true);
  return {
    Attacker: attackerDetails,
    Defender: defenderDetails,
    RoleBoss: defenderDetails,
    FightTime: fightTime,
    comment: 0,
    cpPressInfo: 0,
    failreason: 0,
    MonsterInheritPros: [],
    PreMonsterInheritPros: [],
    RoleBossInfo: {
      Name: String(defender.Name || "邪修"),
      Skills: [],
      Props: { "1": Math.max(1, Math.round(defCombat * 12)), "21000": Math.max(1, Math.round(defCombat * 12)) },
      Combat: Math.max(1, Math.round(defCombat))
    },
    MonsterDetail: []
  };
}

function storeProtoBattleRecord(s, recordId, respObj) {
  const id = String(recordId || "");
  if (!id || !respObj || typeof proto.encodeMessage !== "function") return;
  try {
    const buf = proto.encodeMessage("SCFightResultRespV2", respObj);
    if (!s.battleRecords || typeof s.battleRecords !== "object") s.battleRecords = {};
    s.battleRecords[id] = {
      createdAt: Date.now(),
      encoding: "proto",
      data: Buffer.from(buf).toString("base64")
    };
    const keys = Object.keys(s.battleRecords);
    if (keys.length > 50) {
      keys.sort(function (a, b) {
        return (Number(s.battleRecords[a] && s.battleRecords[a].createdAt) || 0) - (Number(s.battleRecords[b] && s.battleRecords[b].createdAt) || 0);
      });
      while (keys.length > 50) {
        delete s.battleRecords[keys.shift()];
      }
    }
  } catch (e) {}
}

function fairyBattleStruct(s, f, posId) {
  const cfg = fairyCfgById(f.cfgId) || {};
  const level = Number(f.level) || 1;
  const sk = fairySkillMapsFor(cfg, level);
  const bsk = fairyBattleSkillMaps(cfg, f.star, f.starStage);
  const props = rolePropsObj(s);
  return {
    PosId: posId,
    Fairy: {
      RoleId: s.player.roleId,
      CfgId: Number(f.cfgId),
      StarNum: Math.max(1, Number(f.star) || 1),
      StarStage: Number(f.starStage) || 0,
      Level: level,
      SkillIds: sk.ids,
      SkillLvs: sk.lvs,
      BattleSkillIds: bsk.ids,
      BattleSkillLvs: bsk.lvs,
      CurrentSkinId: validShowSkinId(f.currentSkinId),
      SkinIds: Array.isArray(f.skinIds) ? f.skinIds.map(Number) : [],
      CurrentCamp: Number(f.camp) || 0,
      Attrs: {
        Props: {
          1: props[1],
          2: props[2],
          3: props[3],
          4: props[4],
          5: props[5],
          10: props[10],
          21000: props[21000],
          22000: props[22000],
          23000: props[23000]
        }
      },
      Combat: Math.max(1, Math.round(playerCombatScore(s) / Math.max(1, (s.fairies || []).length)))
    },
    Soliders: { Soldiers: {}, AvgSoldierLvl: 1, SoliderProps: {}, Combat: 0 },
    SplitCpDetails: {}
  };
}

// Build the attacker/defender BattleRoleStructV2 pair for a main-stage PVE
// fight. The client's battle bundle simulates from this struct plus the
// barrier's monster group id.
function pveStageBattleBundle(s, stageId, rowOverride) {
  const p = s.player;
  const row = rowOverride || config.barrierRow(stageId) || {};
  const fairies = (s.fairies || []).map(function (f, i) {
    return fairyBattleStruct(s, f, i + 1);
  });
  const attacker = {
    RoleID: p.roleId,
    Name: p.name || "宗主",
    HeadUrl: "",
    ProfessionId: Number(p.professionId) || 1,
    ServerID: p.serverId,
    Combat: playerCombatScore(s),
    GuildName: s.guild ? s.guild.name : "",
    GuildSimpleName: s.guild ? (s.guild.simpleName || s.guild.name) : "",
    Skins: [],
    Sex: Number(p.sex) === 0 ? 0 : 1,
    BattleFairyList: fairies,
    AvgSoldierLvl: 1,
    SoliderNum: 0,
    // The battle bundle builds the main role fighter's mProps straight from
    // QueueProps; an empty map leaves it with 0 HP and the fight ends at once.
    QueueProps: rolePropsObj(s),
    CpDetails: {},
    SoliderPercent: 100,
    BattleFormation: DEFAULT_FORMATION,
    MainCityLv: buildingLevel(s, 1001) || 1
  };
  const monsterGroupId = Number(row.monstersId) || 0;
  let monsterGroupRow = null;
  if (monsterGroupId > 0) {
    try {
      const groups = config.rawTable("monster_tbmonstergroup") || [];
      monsterGroupRow = (Array.isArray(groups) ? groups : []).find(function (g) {
        return Number(g && (g.groupId !== undefined ? g.groupId : g.id)) === monsterGroupId;
      }) || null;
    } catch (e) { monsterGroupRow = null; }
  }
  // Client analysis (BattleResultPVPAnalyse) gates the defender rows on
  // TbAssistBuffValue.get(MainCityLv) (ids 1..50); leaving it unset (=0)
  // hides the entire enemy section. Keep Defender.BattleFairyList empty so
  // the client PVE simulation does not spawn monster ids as fairy fighters.
  const defenderMainCityLv = Math.max(1, Math.min(50,
    Number(monsterGroupRow && monsterGroupRow.jingjie_level) ||
    Number(attacker.MainCityLv) || 1
  ));
  const defender = {
    // PVE: Defender must not look like a PvP opponent (RoleID 0), otherwise the
    // client treats the fight as 5v5 and instantly fails it for lacking fairies.
    RoleID: 0,
    Name: "邪修",
    HeadUrl: "",
    ProfessionId: 1,
    ServerID: 0,
    Combat: Number(row.showCombat) || 1000,
    Skins: [],
    Sex: 1,
    BattleFairyList: [],
    AvgSoldierLvl: 1,
    SoliderNum: 0,
    QueueProps: { 1: 20000, 2: 100, 3: 800, 4: 300, 21000: 20000, 22000: 800, 23000: 300 },
    CpDetails: {},
    SoliderPercent: 100,
    BattleFormation: DEFAULT_FORMATION,
    MainCityLv: defenderMainCityLv
  };
  return {
    row: row,
    attacker: attacker,
    defender: defender,
    monsterGroupId: monsterGroupId,
    sceneId: Number(row.sceneId) || 100
  };
}

function taskStruct(t) {
  return {
    TaskId: t.taskId,
    Progress: t.progress || 0,
    Status: t.status || 0,
    CreateTime: t.createTime || 0,
    ExpiredTime: t.expiredTime || 0
  };
}

function taskListObj(s) {
  return (s.tasks || []).map(taskStruct);
}

function battleStageObj(s) {
  return battleStage.buildInfo(s);
}

function battleStageInfoFrame(s) {
  const b = s && s.battle;
  return {
    name: "SCBattleStageInfoResp",
    obj: {
      RoleId: s && s.player ? s.player.roleId : 0,
      IsOpen: !!(b && b.open),
      OfflineLimit: OFFLINE_LIMIT_MS,
      BattleStageInfo: battleStageObj(s)
    }
  };
}

function worldInfoObj(s) {
  const nowSec = Math.floor((s.createdAt || Date.now()) / 1000);
  const slg = s.slg || { worldId: 1, seasonId: 1 };
  return {
    VirtualWorldId: slg.worldId || 1,
    WorldType: 1,
    CreateTime: nowSec,
    ServerId: s.player.serverId,
    SeasonId: slg.seasonId || 1,
    SeasonStartSec: nowSec,
    SeasonCreateTimeSec: nowSec
  };
}

function worldInfoNtf(s) {
  return {
    name: "SCNtfWorldInfo",
    obj: {
      WorldInfo: worldInfoObj(s),
      IsFirstDayEnterGvg: false,
      MainVwid: (s.slg && s.slg.worldId) || 1,
      ViewVwid: (s.slg && Number(s.slg.viewVwid) > 0 ? Number(s.slg.viewVwid) : ((s.slg && s.slg.worldId) || 1)),
      BattleFieldVwid: 0,
      OrgServerId: s.player.serverId
    }
  };
}

// ---- delegation (宗门悬赏) ----
// The panel lists personal tasks from the GVG delegation pool. Without a
// cross-server GVG backend, expose a stable set of low-star tasks as
// "Ready" so the panel has real entries with configured names/rewards.
function newDelegationTask(s, taskId, instanceId) {
  return {
    Id: Number(instanceId),
    TaskId: Number(taskId),
    Status: 0,
    Fairys: [],
    StartTsMs: 0,
    EndTsMs: 0,
    HasAssisted: false,
    RobCount: 0,
    IsSpecial: false,
    pos: { X: 16, Y: 16 },
    OwnerId: s.player.roleId,
    ProfessionId: s.player.professionId,
    Skins: [],
    OwnerName: s.player.name,
    GuildRank: 0,
    HeadUrl: "",
    Vwid: 1,
    Apprentices: [],
    Lucky: 0
  };
}

function delegationInfos(s) {
  if (!s.delegation || typeof s.delegation !== "object") {
    s.delegation = { infos: [], logs: [], nextId: 900001, refreshDay: "", refreshCount: 0 };
  }
  if (!Array.isArray(s.delegation.logs)) s.delegation.logs = [];
  if (!Number.isFinite(Number(s.delegation.nextId))) s.delegation.nextId = 900001;
  if (!Array.isArray(s.delegation.infos) || s.delegation.infos.length === 0) {
    const ids = [300101, 300102, 300103, 300104];
    s.delegation.infos = ids.map(function (taskId, i) {
      return newDelegationTask(s, taskId, 900001 + i);
    });
    store.save();
  }
  return s.delegation.infos;
}

// ---- activity hall ----
// The client's activity views read ActivityId + display window and then ask
// for activity-specific state when a tab is opened. Push the open activities
// so the hall is populated instead of blank.
//
// Seven-day sign-in (七日登录) is a region-split activity: the official table
// only enables one id per server range. The single player uses id 108 (the
// "parameter=1" variant, so day unlock uses the character create day) and the
// client's server-range check is relaxed in the web harness.
const SEVEN_DAY_ACTIVITY_ID = 108;

function loginDayNum(s) {
  const created = Number(s.player && s.player.createTime) || Date.now();
  // Count calendar days (inclusive), matching the client's GetPlayerCreateDays
  // display: an account created yesterday has day 1 and day 2 unlocked.
  const day = 86400000;
  const zero = function (t) { return Math.floor(t / day) * day; };
  return Math.max(1, Math.min(7, Math.floor((zero(Date.now()) - zero(created)) / day) + 1));
}

function sevenSignRewarded(s) {
  s.sevenSign = s.sevenSign || {};
  const list = s.sevenSign[String(SEVEN_DAY_ACTIVITY_ID)];
  return Array.isArray(list) ? list.map(Number) : [];
}

// ---- limited-time activity framework (fund / gacha / rank / battlepass) ----
function activityRowById(activityId) {
  const rows = config.table("activity_control_tbactivityopen") || [];
  return rows.find(function (r) { return Number(r.activy_id) === Number(activityId); }) || null;
}

function activityTypeOf(activityId) {
  const row = activityRowById(activityId);
  return row ? (Number(row.act_type) || 0) : 0;
}

function activityState(s, activityId) {
  if (!s.activities || typeof s.activities !== "object") s.activities = {};
  const key = String(Number(activityId) || activityId);
  if (!s.activities[key] || typeof s.activities[key] !== "object") {
    s.activities[key] = { progress: {}, rewarded: [], commodityIdId: [], data: {} };
  }
  const st = s.activities[key];
  if (!st.progress || typeof st.progress !== "object") st.progress = {};
  if (!Array.isArray(st.rewarded)) st.rewarded = [];
  if (!Array.isArray(st.commodityIdId)) st.commodityIdId = [];
  if (!st.data || typeof st.data !== "object") st.data = {};
  return st;
}

function activityGiftIds(activityId, actType) {
  const id = Number(activityId);
  const t = Number(actType) || 0;
  const raw = function (name) { return config.rawTable(name) || []; };
  if (t === 41) {
    const row = raw("act_fund_tbfund").find(function (r) { return Number(r.id) === id; });
    return row && Number(row.gift) > 0 ? [Number(row.gift)] : [];
  }
  if (t === 38) {
    const row = raw("act_turntable_tbturntable").find(function (r) { return Number(r.id) === id; });
    return row && Array.isArray(row.gift) ? row.gift.map(Number) : [];
  }
  if (t === 97) {
    const row = raw("act_corona_tbactcorona").find(function (r) { return Number(r.activity_id) === id; });
    return row && Array.isArray(row.gift_id) ? row.gift_id.map(Number) : [];
  }
  if (t === 89) {
    const row = raw("act_pyramid_tbactpyramid").find(function (r) { return Number(r.activity_id) === id; });
    return row && Array.isArray(row.gift_id) ? row.gift_id.map(Number) : [];
  }
  if (t === 91) {
    const row = raw("act_eggs_tbacteggs").find(function (r) { return Number(r.activity_id) === id; });
    return row && Array.isArray(row.gift_id) ? row.gift_id.map(Number) : [];
  }
  if (t === 74) {
    const row = raw("acttanbao_tbtanbao").find(function (r) { return Number(r.id) === id; });
    return row && Array.isArray(row.gift) ? row.gift.map(Number) : [];
  }
  if (t === 32) {
    const row = raw("act_battlepass_tbbattlepass").find(function (r) { return Number(r.id) === id; });
    return row && Array.isArray(row.gift) ? row.gift.map(Number) : [];
  }
  if (activityMinigames) {
    const extraIds = activityMinigames.grantIdsFor(id, t);
    if (extraIds.length) return extraIds;
  }
  const openRow = activityRowById(id);
  if (openRow && Array.isArray(openRow.parameter3)) return openRow.parameter3.map(Number).filter(function (n) { return n > 0; });
  return [];
}

function activityCommodityIds(s, activityId, actType, st) {
  const set = new Set((st && st.commodityIdId ? st.commodityIdId : []).map(Number));
  const r = rechargeState(s, Date.now());
  activityGiftIds(activityId, actType).forEach(function (gid) {
    if (Number(r.history[String(gid)]) > 0 || Number(s.giftBought && s.giftBought[gid]) > 0) set.add(gid);
  });
  return Array.from(set).sort(function (a, b) { return a - b; });
}

function activityTotalChargeControl(activityId) {
  const rows = config.rawTable("act_totalcharge_tblccontrol") || [];
  return rows.find(function (r) { return Number(r.activity_id) === Number(activityId); }) || null;
}

function activityScoreValue(s, activityId, actType, st) {
  const type = Number(actType) || activityTypeOf(activityId);
  if (type === 15) {
    const ctrl = activityTotalChargeControl(activityId);
    if (ctrl && Array.isArray(ctrl.score_item) && ctrl.score_item.length) {
      const itemId = Number(ctrl.score_item[0][0]) || 0;
      return Number(s.items[String(itemId)]) || 0;
    }
    return Number(st.progress.Score) || 0;
  }
  if (type === 38) return Number(st.data.totalDraws) || 0;
  if (type === 97) return Number(st.data.score) || Number(st.progress.Score) || 0;
  if (type === 70) return Number(st.data.totalDrawCnt) || 0;
  if (type === 89) return Number(st.data.totalDrawCount) || 0;
  if (type === 91) return Number(st.data.points) || 0;
  if (type === 74) return Number(st.data.totalOpenCnt) || 0;
  if (type === 16) return activitySelfScore(s, Number(activityId)) || 0;
  if (activityMinigames) {
    const miniScore = activityMinigames.scoreFor(s, activityId, type, st);
    if (miniScore !== null && miniScore !== undefined) return Number(miniScore) || 0;
  }
  return Number(st.progress.Score) || 0;
}

function activityProgressDict(s, activityId, actType, st) {
  const out = {};
  Object.keys(st.progress || {}).forEach(function (k) { out[String(k)] = Number(st.progress[k]) || 0; });
  out.Score = activityScoreValue(s, activityId, actType, st);
  if (Number(actType) === 38) {
    out.all = Number(st.data.totalDraws) || 0;
    out.index = Number(st.data.groupIndex) || 0;
  }
  if (activityMinigames) {
    activityMinigames.progressExtra(s, activityId, Number(actType), st, out);
  }
  return out;
}

// Total-charge activities show progress through a dedicated score item
// (e.g. item 81, 1 RMB -> 10 points). Grant it when a recharge completes so
// the cumulative-recharge panels light up with real values.
function grantTotalChargeScore(s, gift, count) {
  const price = Number(gift && gift.price) || 0;
  if (!(price > 0)) return [];
  const times = Math.max(1, Number(count) || 1);
  const ctrls = config.rawTable("act_totalcharge_tblccontrol") || [];
  // Only the score items of activities that are currently pushed to this server.
  const rows = (config.table("activity_control_tbactivityopen") || []).filter(function (a) { return !a.delete; });
  const openIds = new Set(rows.map(function (a) { return Number(a.activy_id); }));
  const itemPoints = {};
  ctrls.forEach(function (c) {
    if (!openIds.has(Number(c.activity_id))) return;
    if (!Array.isArray(c.score_item) || !c.score_item.length) return;
    const itemId = Number(c.score_item[0][0]) || 0;
    const rate = Number(c.score_item[0][1]) || 0;
    if (itemId > 0 && rate > 0) itemPoints[itemId] = Math.max(itemPoints[itemId] || 0, rate);
  });
  const gained = [];
  Object.keys(itemPoints).forEach(function (iid) {
    const num = price * itemPoints[iid] * times;
    if (num > 0) {
      addItem(s, Number(iid), num);
      gained.push({ ItemId: Number(iid), ItemNum: num });
    }
  });
  return gained;
}

// ---- activity-specific payload builders & state helpers ----
function astData(st) {
  if (!st.data || typeof st.data !== "object") st.data = {};
  return st.data;
}

function pickWeighted(rows, weightFn) {
  const list = (rows || []).filter(function (r) { return (Number(weightFn(r)) || 0) > 0; });
  if (!list.length) return null;
  let total = 0;
  list.forEach(function (r) { total += Number(weightFn(r)) || 0; });
  let roll = Math.random() * total;
  for (let i = 0; i < list.length; i++) {
    roll -= Number(weightFn(list[i])) || 0;
    if (roll <= 0) return list[i];
  }
  return list[list.length - 1];
}

function consumeItems(s, itemId, count) {
  const have = Number(s.items[String(itemId)]) || 0;
  if (itemId <= 0 || count <= 0 || have < count) return false;
  const left = have - count;
  if (left > 0) s.items[String(itemId)] = left; else delete s.items[String(itemId)];
  progressTrack.trackItemSpent(s, itemId, count);
  return true;
}

function addRewardPairs(s, pairs, outItems) {
  const items = config.pairsToItems(pairs);
  items.forEach(function (it) {
    addItem(s, it.ItemId, it.ItemNum);
    if (outItems) outItems.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
  });
  return items;
}

// ---- Corona wheel (act_type 97) ----
function coronaRow(activityId) {
  return (config.rawTable("act_corona_tbactcorona") || []).find(function (r) {
    return Number(r.activity_id) === Number(activityId);
  }) || null;
}
function coronaWheelConf(wheelId) {
  return (config.rawTable("act_corona_tbcoronawheel") || []).find(function (r) {
    return Number(r.wheel_id) === Number(wheelId);
  }) || null;
}
function coronaPools(wheelId) {
  return (config.rawTable("act_corona_tbcoronawheelpool") || []).filter(function (r) {
    return Number(r.wheel_id) === Number(wheelId);
  });
}
function coronaDefaultLeft(wheelId) {
  const left = {};
  coronaPools(wheelId).forEach(function (r) {
    left[Number(r.pool_id)] = Math.max(1, Number(Array.isArray(r.reward_copies) && r.reward_copies[0]) || 1);
  });
  return left;
}
function coronaWheelState(activityId, ast, wheelId) {
  const d = astData(ast);
  if (!d.wheels || typeof d.wheels !== "object") d.wheels = {};
  const key = String(wheelId);
  if (!d.wheels[key] || typeof d.wheels[key] !== "object") {
    d.wheels[key] = {
      freeDrawTime: 0,
      leftItem: coronaDefaultLeft(wheelId),
      bigReward: {},
      historyReward: {},
      totalDrawCount: 0,
      rounds: 0
    };
  }
  const w = d.wheels[key];
  if (!w.leftItem || typeof w.leftItem !== "object") w.leftItem = coronaDefaultLeft(wheelId);
  if (!w.bigReward || typeof w.bigReward !== "object") w.bigReward = {};
  if (!w.historyReward || typeof w.historyReward !== "object") w.historyReward = {};
  w.totalDrawCount = Number(w.totalDrawCount) || 0;
  w.rounds = Number(w.rounds) || 0;
  return w;
}
function coronaWheelObj(wheelId, w) {
  const left = {};
  Object.keys(w.leftItem || {}).forEach(function (k) { left[Number(k)] = Number(w.leftItem[k]) || 0; });
  const big = {};
  Object.keys(w.bigReward || {}).forEach(function (k) { big[Number(k)] = Number(w.bigReward[k]) || 0; });
  const hist = {};
  Object.keys(w.historyReward || {}).forEach(function (k) { hist[Number(k)] = Number(w.historyReward[k]) || 0; });
  return {
    WheelId: Number(wheelId),
    FreeDrawTime: Number(w.freeDrawTime) || 0,
    LeftItem: left,
    BigReward: big,
    HistoryReward: hist,
    TotalDrawCount: Number(w.totalDrawCount) || 0
  };
}
function coronaInfoObj(s, activityId, ast) {
  const row = coronaRow(activityId);
  const d = astData(ast);
  const wheels = [];
  (row && Array.isArray(row.wheel_ids) ? row.wheel_ids : []).forEach(function (wid) {
    const w = coronaWheelState(activityId, ast, wid);
    wheels.push(coronaWheelObj(wid, w));
  });
  return {
    Score: Number(d.score) || 0,
    Wheels: wheels,
    DailyScore: Number(d.dailyScore) || 0,
    DailyScoreRewardTaken: Number(d.dailyRewardTaken) || 0,
    HistoryCount: Number(d.historyCount) || 0
  };
}

// ---- Fishing (act_type 70) ----
function fishingSetRow(activityId) {
  return (config.rawTable("act_fishing_tbactfishingset") || []).find(function (r) {
    return Number(r.id) === Number(activityId);
  }) || null;
}
function fishingInfoObj(s, activityId, ast) {
  const d = astData(ast);
  const book = {};
  Object.keys(d.book || {}).forEach(function (k) {
    const b = d.book[k] || {};
    book[Number(k)] = { MaxWeight: Number(b.maxWeight) || 0, IsRewarded: !!b.rewarded };
  });
  const draws = (d.draws || []).slice(-20).map(function (dr) {
    return {
      Time: Number(dr.time) || 0,
      FishInfos: (dr.fish || []).map(function (f) {
        return { FishId: Number(f.fishId), Weight: Number(f.weight), Rewards: f.rewards || [] };
      })
    };
  });
  return {
    FishingBook: book,
    SpecialFish: [],
    DrawInfos: draws,
    MapId: Number(d.mapId) || 1,
    FishBookAllCollect: {},
    FishBookAllCrown: {},
    TotalDrawCnt: Number(d.totalDrawCnt) || 0,
    IsSpecialFishRewarded: false
  };
}

// ---- Pyramid (act_type 89) ----
function pyramidRow(activityId) {
  return (config.rawTable("act_pyramid_tbactpyramid") || []).find(function (r) {
    return Number(r.activity_id) === Number(activityId);
  }) || null;
}
function pyramidInfoObj(s, activityId, ast) {
  const d = astData(ast);
  const row = pyramidRow(activityId);
  const defaultBig = row && Array.isArray(row.choose_item) && row.choose_item[0] && Array.isArray(row.choose_item[0][1])
    ? Number(row.choose_item[0][1][0]) || 0 : 0;
  return {
    CurrentRound: Number(d.currentRound) || 1,
    CurrentLevel: Number(d.currentLevel) || 1,
    SelectBigRewardId: Number(d.selectBigRewardId) || 0,
    TotalDrawCount: Number(d.totalDrawCount) || 0,
    CurrentRoundDrawCount: Number(d.currentRoundDrawCount) || 0,
    FreeDailyUsed: !!d.freeDailyUsed,
    ProgressRewardRound: Number(d.progressRewardRound) || 0,
    RewardHistoryRead: [],
    RewardHistoryUnRead: (d.history || []).map(function (h) { return { Round: Number(h.round) || 0, Rewards: h.rewards || [] }; }),
    DefaultSelectBigRewardId: Number(d.defaultSelectBigRewardId) || defaultBig,
    RoundDrawCounts: d.roundDrawCounts || {},
    DailyDrawCount: Number(d.dailyDrawCount) || 0
  };
}

// ---- Eggs (act_type 91) ----
function eggsRow(activityId) {
  return rawTableSafe("act_eggs_tbacteggs").find(function (r) {
    return Number(r.activity_id) === Number(activityId);
  }) || null;
}
function eggsRewardRowsFor(activityId) {
  return rawTableSafe("act_eggs_tbeggsreward").filter(function (r) {
    return Number(r.activity_id) === Number(activityId);
  }).sort(function (a, b) { return Number(a.level) - Number(b.level); });
}
function eggsNestRowsFor(activityId) {
  return rawTableSafe("act_eggs_tbnestlevel").filter(function (r) {
    return Number(r.activity_id) === Number(activityId);
  }).sort(function (a, b) { return Number(a.level) - Number(b.level); });
}
function eggsTypeRowsFor(activityId) {
  return rawTableSafe("act_eggs_tbeggstype").filter(function (r) {
    return Number(r.activity_id) === Number(activityId) || !Number(r.activity_id);
  });
}
// 每个奖励档位的抽取权重由 act_eggs_tbnestlevel.level_up_random/level_times 与
// act_eggs_tbeggsreward.hard_pity/level 共同推导（无灵巢表时用 hard_pity+档位推导），
// 不再把所有档位权重写死为 1。
function eggsRewardWeight(row, nestRow, nestLevel) {
  const level = Math.max(1, Math.round(combatFiniteNum(row && row.level, 1)));
  const pity = Math.max(0, Math.round(combatFiniteNum(row && row.hard_pity, 0)));
  const nl = Math.max(1, Math.round(combatFiniteNum(nestLevel, 1)));
  let weight;
  if (nestRow) {
    const rnd = Array.isArray(nestRow.level_up_random) ? nestRow.level_up_random : [];
    const stay = Math.max(0, combatFiniteNum(rnd[0], 50));
    const up = Math.max(0, combatFiniteNum(rnd[1], 50));
    if (level <= nl) {
      if (level === nl) weight = Math.max(stay, 10);
      else weight = Math.max(10, Math.round(stay / (2 * (nl - level + 1))));
    } else {
      weight = up / Math.pow(2, level - nl - 1);
      if (pity > 0) weight = weight / (pity + 1);
    }
  } else if (pity > 0) {
    weight = 40 / ((pity + 1) * level);
  } else {
    weight = 40 / level;
  }
  return Math.max(1, Math.round(weight || 1));
}
function eggsInfoObj(s, activityId, ast) {
  const d = astData(ast);
  const boxInv = {};
  Object.keys(d.boxInventory || {}).forEach(function (k) { boxInv[Number(k)] = Number(d.boxInventory[k]) || 0; });
  const lvlRewards = {};
  Object.keys(d.levelActualRewards || {}).forEach(function (k) {
    lvlRewards[Number(k)] = { Rewards: d.levelActualRewards[k] || [] };
  });
  return {
    ChosenBeastId: Number(d.chosenBeastId) || 0,
    Grid: Array.isArray(d.grid) ? d.grid.map(Number) : [],
    Points: Number(d.points) || 0,
    LevelHitCounts: d.levelHitCounts || {},
    TotalHatchCount: Number(d.totalHatchCount) || 0,
    PityCounters: d.pityCounters || {},
    DailyPoints: Number(d.dailyPoints) || 0,
    DailyRewardClaimed: Number(d.dailyRewardClaimed) || 0,
    HatchItemConsumed: Number(d.hatchItemConsumed) || 0,
    RewardHistoryRead: {},
    RewardHistoryUnRead: {},
    BoxInventory: boxInv,
    BasketCount: Number(d.basketCount) || 0,
    NestLevel: Number(d.nestLevel) || 1,
    NestMultiplier: Number(d.nestMultiplier) || 1,
    BoxOpenedCounts: d.boxOpenedCounts || {},
    LevelActualRewards: lvlRewards
  };
}

// ---- TanBao (act_type 74) ----
function tanbaoRow(activityId) {
  return (config.rawTable("acttanbao_tbtanbao") || []).find(function (r) {
    return Number(r.id) === Number(activityId);
  }) || null;
}
function tanbaoInfoObj(s, activityId, ast) {
  const d = astData(ast);
  const row = tanbaoRow(activityId);
  const opened = (d.openedBoxRewards || []).slice(-30).map(function (b) {
    return {
      Rate: Number(b.rate) || 0,
      Rewards: b.rewards || [],
      TanBaoType: Number(b.tanBaoType) || 0,
      BoxIdx: Number(b.boxIdx) || 0
    };
  });
  const normalIds = [];
  const groupRows = (config.rawTable("acttanbao_tbtanbaogroup") || []).filter(function (g) {
    return row && Number(g.groupid) === Number(row.normal_reward_group);
  });
  groupRows.slice(0, 6).forEach(function (g, i) { normalIds.push(i + 1); });
  return {
    TotalOpenCnt: Number(d.totalOpenCnt) || 0,
    SelectWishRewardIdx: Number(d.selectWishRewardIdx) || 0,
    OpenedBoxRewards: opened,
    CostItemCnt: Number(d.costItemCnt) || 0,
    RewardedHuntTaskIds: (ast.rewarded || []).map(Number),
    NormalBoxIds: normalIds,
    Rate: Number(d.rate) || 0
  };
}

// ---- activity hall roster ----
// The official table carries every variant/time window for every server
// range (220 battle-pass rows, 96 cumulative-charge rows, ...).  The local
// server keeps every feature reachable regardless of the calendar window,
// but publishes one representative tab per feature so the client does not
// render dozens of duplicate/expired tabs (previously 53 tabs in 超值活动).
const ACT_LOCALIZATION = () => config.rawTable("localization_Chinese") || {};
// Gacha features whose official rows only target server ranges 1001+.
// Publish one representative row for each with a matching ServerId so the
// client can bind it locally.
const EXTRA_ACTIVITY_ROWS = [1080801, 387, 416, 345, 360, 1080501, 106031, 1092301, 107011, 389, 91001]; // corona / pyramid / eggs / fishing / 元宝树 / 赐福 / 开箱 / 炸弹 / 大富翁 / 宾果 / 方块
const PREFERRED_ACTIVITY_ROWS = {
  15: 9013,   // 累充活动
  32: 10302,  // 吕洞宾法录 (battle pass)
  38: 10203,  // 问卦寻仙 (turntable)
  51: 91001,  // 方块探宝 (block)
  61: 106031, // 造化莲台 (openbox)
  63: 107011, // 大富翁 (monopoly)
  70: 345,    // 仙府垂钓
  74: 346,    // 龙宫探宝
  80: 360,    // 元宝树
  81: 389,    // 宾果 (bingo)
  89: 387,    // 轮回试炼 (pyramid)
  90: 1080501,// 赐福 (ancestor blessings)
  91: 416,    // 灵兽对对碰 (eggs)
  97: 1080801,// 庆典转盘 (corona wheel)
  100: 1092301 // 炸弹寻宝 (bomb)
};

function actServerListParts(spec) {
  return String(spec || "").trim().split(/[;,]/).map(function (p) { return p.trim(); }).filter(Boolean);
}
function actCoversServer(spec, sid) {
  const parts = actServerListParts(spec);
  if (!parts.length) return true;
  return parts.some(function (part) {
    const m = /^(\d+)\s*[-~]\s*(\d+)$/.exec(part);
    if (m) return sid >= Number(m[1]) && sid <= Number(m[2]);
    const v = Number(part);
    return Number.isFinite(v) && v === sid;
  });
}
function actFirstServerId(spec, fallback) {
  const parts = actServerListParts(spec);
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\d+)\s*[-~]\s*(\d+)$/.exec(parts[i]);
    if (m && Number(m[1]) > 0) return Number(m[1]);
    const v = Number(parts[i]);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return fallback;
}
function activityServerIdFor(a, playerServerId) {
  const sid = Number(playerServerId) || 1;
  if (!a) return sid;
  if (actCoversServer(a.server_list, sid)) return sid;
  return actFirstServerId(a.server_list, sid);
}
function activityTabLabel(a) {
  const loc = ACT_LOCALIZATION();
  const key = String(a && a.name || "");
  return String(loc[key] || key || (a && a.activy_id) || "");
}

function activityInfoPush(s, activityId) {
  const a = activityRowById(activityId);
  if (!a) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  return { name: "SCNotifyActivityInfo", obj: { Infos: [activityInfoObj(s, a, nowSec)] } };
}

function activityInfoObj(s, a, nowSec, overrides) {
  const activityId = Number(a.activy_id);
  const actType = Number(a.act_type) || activityTypeOf(activityId);
  const astKey = String(activityId);
  const ast = (s.activities && s.activities[astKey] && typeof s.activities[astKey] === "object")
    ? s.activities[astKey]
    : { progress: {}, rewarded: [], commodityIdId: [], data: {} };
  if (!ast.progress || typeof ast.progress !== "object") ast.progress = {};
  if (!Array.isArray(ast.rewarded)) ast.rewarded = [];
  if (!Array.isArray(ast.commodityIdId)) ast.commodityIdId = [];
  if (!ast.data || typeof ast.data !== "object") ast.data = {};
  const progressDict = activityProgressDict(s, activityId, actType, ast);
  const base = {
    ActivityId: activityId,
    ShowBeginTime: nowSec - 86400,
    ShowEndTime: nowSec + 30 * 86400,
    BeginTime: nowSec - 86400,
    EndTime: nowSec + 30 * 86400,
    Rewarded: ast.rewarded.slice(),
    LastUpdateTime: nowSec,
    RewardedTaskIds: [],
    CommodityIdId: activityCommodityIds(s, activityId, actType, ast),
    ProgressDict: progressDict,
    NextRefreshTime: nowSec + 86400,
    ExchangeShop: {},
    IsFinalRewarded: false,
    ServerId: activityServerIdFor(a, s.player && s.player.serverId)
  };
  if (actType === 97) base.ActCoronaInfo = coronaInfoObj(s, activityId, ast);
  if (actType === 70) base.FishingInfo = fishingInfoObj(s, activityId, ast);
  if (actType === 89) base.ActPyramidInfo = pyramidInfoObj(s, activityId, ast);
  if (actType === 91) base.ActEggsInfo = eggsInfoObj(s, activityId, ast);
  if (actType === 74) base.ActTanBao = tanbaoInfoObj(s, activityId, ast);
  if (activityMinigames) {
    const extra = activityMinigames.infoFor(s, activityId, actType, ast);
    if (extra) Object.assign(base, extra);
  }
  return Object.assign(base, overrides || {});
}

function sevenActivityInfoObj(s, nowSec) {
  const rows = config.table("activity_control_tbactivityopen");
  const row = rows.find(function (r) { return Number(r.activy_id) === SEVEN_DAY_ACTIVITY_ID; }) ||
    { activy_id: SEVEN_DAY_ACTIVITY_ID };
  return activityInfoObj(s, row, nowSec, {
    ShowBeginTime: nowSec - 7 * 86400,
    BeginTime: nowSec - 7 * 86400,
    // Must fall inside the activity's server_list (1226-1396 for id 108) or
    // the client's ActivityControlData drops the info as "other server".
    ServerId: 1240,
    SevenDaySignInfo: { RewardedDayNums: sevenSignRewarded(s) }
  });
}

function selectedActivityRows(s, serverId) {
  const rows = config.activities(0).filter(function (a) { return !a.delete; });
  const extraSet = new Set(EXTRA_ACTIVITY_ROWS);
  // The generic table publishes 108 with ServerId=1, which fails the client's
  // original server_list check (108 covers server range 1226-1396). Replace
  // that entry with the dedicated seven-day payload carrying ServerId=1240 and
  // SevenDaySignInfo so BindOriginActivityOpen accepts it.
  //
  // Local single-player keeps feature tabs reachable outside their original
  // calendar window (otherwise an account a few days old sees no gacha/rank
  // pages at all).  Only one representative per feature is published to avoid
  // dozens of duplicate 超值活动 tabs.
  const candidates = rows.filter(function (a) {
    const id = Number(a.activy_id);
    if (id === SEVEN_DAY_ACTIVITY_ID) return false;
    if (extraSet.has(id)) return true;
    return actCoversServer(a.server_list, serverId);
  });
  const byEntrance = new Map();
  candidates.forEach(function (a) {
    const ent = Number(a.entrance_id) || 0;
    if (!byEntrance.has(ent)) byEntrance.set(ent, new Map());
    const byType = byEntrance.get(ent);
    const type = Number(a.act_type) || 0;
    if (!byType.has(type)) byType.set(type, []);
    byType.get(type).push(a);
  });
  const selected = [];
  byEntrance.forEach(function (byType) {
    byType.forEach(function (group, type) {
      const preferredId = PREFERRED_ACTIVITY_ROWS[type];
      if (preferredId) {
        const pref = group.find(function (a) { return Number(a.activy_id) === preferredId; });
        if (pref) { selected.push(pref); return; }
      }
      const byLabel = new Map();
      group.forEach(function (a) {
        const label = activityTabLabel(a);
        const prev = byLabel.get(label);
        if (!prev || Number(a.unlock || 0) < Number(prev.unlock || 0) ||
            (Number(a.unlock || 0) === Number(prev.unlock || 0) && Number(a.activy_id) < Number(prev.activy_id))) {
          byLabel.set(label, a);
        }
      });
      if (byLabel.size > 2) {
        // Many themed variants for one feature (e.g. weekly battle-pass /
        // cumulative-charge skins): keep just the first one.
        const first = group.slice().sort(function (a, b) {
          return Number(a.unlock || 0) - Number(b.unlock || 0) || Number(a.activy_id) - Number(b.activy_id);
        })[0];
        if (first) selected.push(first);
      } else {
        byLabel.forEach(function (a) { selected.push(a); });
      }
    });
  });
  return selected;
}

function activityInfosObj(s, limit) {
  const nowSec = Math.floor(Date.now() / 1000);
  const serverId = Number(s.player && s.player.serverId) || 1;
  const selected = selectedActivityRows(s, serverId);
  const list = [sevenActivityInfoObj(s, nowSec)];
  selected.forEach(function (a) { list.push(activityInfoObj(s, a, nowSec)); });
  if (limit && list.length > limit) list.length = limit;
  if (!list.some(function (x) { return x.ActivityId === SEVEN_DAY_ACTIVITY_ID; })) {
    list.push(sevenActivityInfoObj(s, nowSec));
  }
  return list;
}

// ---- SLG world map ----
// The world map is server-authoritative. A march has a full lifecycle:
//   SETOUT (travel) -> EXPLOITING (gather) | BATTLE (monster) -> RETURN -> home
// Every transition is persisted, so a march survives reconnects and keeps
// settling through tick() even while no request is in flight.
const SLG_TUNING = (function () {
  const fallbackSchedule = [{ hour: 12, amount: 120 }, { hour: 18, amount: 120 }];
  const freeSchedule = constantFreeEnergySchedule("slg_free_energy", fallbackSchedule);
  let freeAmount = 0;
  freeSchedule.forEach(function (slot) {
    if (Number(slot.amount) > freeAmount) freeAmount = Number(slot.amount);
  });
  return {
    moveSpeed: 2.0,          // grid cells per second (SCArmyGoToBattlePreviewResp.FinalMoveSpeed)
    minTravelMs: 3000,
    maxTravelMs: 90000,
    gatherSpeed: 4000,       // resource units per second
    baseCarry: 12000,
    carryPerLevel: 4000,
    monsterRespawnMs: 180000,
    resourceRespawnMs: 600000,
    energyCost: constantNumber("slg_initial_move_single", 20),
    energyMax: constantNumber("slg_energy_max", 200),
    energyRiseMs: constantNumber("slg_energy_rise", 180000),
    freeEnergy: freeAmount > 0 ? freeAmount : 120,
    freeEnergySchedule: freeSchedule,
    armyLimitGuild: constantNumber("slg_initial_move_guild", 3),
    armyLimitDay: constantNumber("slg_initial_move_day", 2),
    scoutCastleLimit: constantNumber("slg_scout_castle_limit", 10),
    scoutCostPairs: constantPairs("slg_scout_cost", [[3, 5000]]),
    energyItemId: 15,        // EItemCurrency.xingjuntili
    armyTypeGather: 35,      // PsArmyType.GATHER_NEW_RES
    workSetout: 1,           // PsArmyWorkType.SETOUT
    workReturn: 2,
    workExploiting: 11
  };
})();
const PS_ARMY_STATUS_REST = 0;
const PS_ARMY_STATUS_BATTLE = 2;
const DEFAULT_FORMATION = 40001; // PbBattleFormationType.BATTLE_FORMATION_SLG_ATK1

function ensureSlg(s) {
  if (!s.slg) s.slg = { worldId: 1, seasonId: 1, x: 15, y: 15, hp: 100 };
  const slg = s.slg;
  if (!Array.isArray(slg.nodes)) slg.nodes = [];
  if (!Array.isArray(slg.armies)) slg.armies = [];
  if (!Number.isFinite(slg.homeX)) slg.homeX = Number(slg.x) || 15;
  if (!Number.isFinite(slg.homeY)) slg.homeY = Number(slg.y) || 15;
  if (!Number.isFinite(slg.energyAt)) slg.energyAt = Date.now();
  if (!slg.freeEnergyClaimed || typeof slg.freeEnergyClaimed !== "object") slg.freeEnergyClaimed = {};
  if (!slg.nodes.length) {
    const resRows = config.slgResources();
    const monRows = config.slgMonsters();
    const used = {};
    function freePos(radius, i) {
      const angle = (i * 2.39996) % (Math.PI * 2);
      const r = radius + (i % 3);
      let x = Math.round(slg.x + Math.cos(angle) * r);
      let y = Math.round(slg.y + Math.sin(angle) * r);
      const size = config.slgMapSize(2);
      x = Math.max(1, Math.min(size.width - 1, x));
      y = Math.max(1, Math.min(size.height - 1, y));
      let guard = 0;
      while (used[x + "," + y] && guard++ < 20) { x += 1; y += 1; }
      used[x + "," + y] = true;
      return { x: x, y: y };
    }
    for (let i = 0; i < 10 && resRows.length; i++) {
      const cfg = resRows[i % resRows.length];
      const pos = freePos(4, i);
      slg.nodes.push({
        id: 5000 + i,
        type: 3, // MapNode_Res
        x: pos.x,
        y: pos.y,
        metaId: cfg.id,
        level: cfg.level,
        resType: cfg.resType || 3,
        ownerId: 0,
        total: cfg.resReserves || 0,
        remain: Math.round((cfg.resReserves || 1000) * 0.3),
        used: 0,
        updateTime: 0
      });
    }
    for (let i = 0; i < 8 && monRows.length; i++) {
      const cfg = monRows[i % monRows.length];
      const pos = freePos(6, i + 10);
      slg.nodes.push({
        id: 6000 + i,
        type: 2, // MapNode_Npc
        x: pos.x,
        y: pos.y,
        metaId: cfg.id,
        level: cfg.level,
        ownerId: 0,
        power: monsterBasePower(cfg.level || 1),
        updateTime: 0
      });
    }
    slg.nodesCenterX = Number(slg.x) || 15;
    slg.nodesCenterY = Number(slg.y) || 15;
  }
  return slg;
}

// The player's city. Marches always start from the avatar position and carry
// loot back to the city, mirroring the client's own travel-time prediction.
function slgCity(s) {
  const slg = ensureSlg(s);
  return { x: slg.homeX, y: slg.homeY };
}

function marchTravelMs(fromX, fromY, toX, toY) {
  const dx = Number(toX) - Number(fromX);
  const dy = Number(toY) - Number(fromY);
  const dist = Math.sqrt(dx * dx + dy * dy);
  const ms = Math.ceil((dist / SLG_TUNING.moveSpeed) * 1000);
  return Math.max(SLG_TUNING.minTravelMs, Math.min(SLG_TUNING.maxTravelMs, ms));
}

// Army strength is derived from the player's real progression (fairies, gear,
// artifacts, pets, zhibao, treasures, sutras, skins, chuancheng, fabao, dujie),
// weighted by the official attr_tbattr combat/assist metadata. Pure read-only
// calculation: idempotent, safe for missing/malformed fields and never NaN.
let attrCombatCfgCache = null;
function attrCombatCfgMap() {
  if (attrCombatCfgCache) return attrCombatCfgCache;
  const map = {};
  rawTableSafe("attr_tbattr").forEach(function (r) {
    const id = Number(r && r.id);
    if (id > 0) map[String(id)] = r;
  });
  attrCombatCfgCache = map;
  return map;
}
function attrCombatRow(id) {
  const nid = Number(id);
  if (!Number.isFinite(nid)) return null;
  return attrCombatCfgMap()[String(nid)] || null;
}
function attrUnitCombat(id, fallback) {
  const row = attrCombatRow(id);
  const v = row ? Number(row.unit_combat) : NaN;
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
function attrAssistValue(id, fallback) {
  const row = attrCombatRow(id);
  const v = row ? Number(row.assist_value) : NaN;
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
function combatFiniteNum(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// Client DisplayCombatSet (TbPowerOverview group!=0 → CombatType via
// GetPowerCountType2CombatTypes). PlayerData.GetTotalCombat() only sums
// CombatDic entries whose key is in this set (keys 1/2/4 are ignored).
const COMBAT_DISPLAY_KEYS = [3, 5, 6, 7, 12, 14, 15, 16, 17, 18, 19, 20, 21, 28, 29, 30, 31, 32, 33, 36, 40, 42, 45, 46, 47, 48, 50, 200];
const COMBAT_DISPLAY_KEY_SET = {};
COMBAT_DISPLAY_KEYS.forEach(function (k) { COMBAT_DISPLAY_KEY_SET[String(k)] = true; });

function combatBucketAdd(map, key, value) {
  const k = String(Number(key));
  if (!COMBAT_DISPLAY_KEY_SET[k]) return;
  const v = Math.max(0, Math.round(combatFiniteNum(value, 0)));
  if (v <= 0) return;
  map[k] = (Number(map[k]) || 0) + v;
}

let _combatDiscipleRealmRank = null;
// Monotonic progression rank for a TbDiscipleJingjie id (group then lvl) so
// every realm breakthrough increases combat power, even across group changes.
function discipleRealmRankForCombat(realmId) {
  if (!_combatDiscipleRealmRank) {
    _combatDiscipleRealmRank = new Map();
    try {
      const rows = (config.rawTable("disciple_tbdisciplejingjie") || []).slice().sort(function (a, b) {
        return (Number(a.jingjie_group) || 0) - (Number(b.jingjie_group) || 0) ||
          (Number(a.lvl) || 0) - (Number(b.lvl) || 0) ||
          (Number(a.id) || 0) - (Number(b.id) || 0);
      });
      rows.forEach(function (r, idx) {
        if (r && Number(r.id) > 0) _combatDiscipleRealmRank.set(Number(r.id), idx + 1);
      });
    } catch (e) {}
  }
  return _combatDiscipleRealmRank.get(Number(realmId)) || 1;
}

// Single source of truth for combat power: returns the per-CombatType
// breakdown whose values sum to playerCombatScore(). Every key is in the
// client's DisplayCombatSet so the lobby top HUD sums the full value.
let _combatFabaoRank = null;
function fabaoCombatRank(cfgId) {
  if (!_combatFabaoRank) {
    _combatFabaoRank = new Map();
    try {
      const rows = (config.rawTable("majorrole_tbmrolelevel") || []).slice().sort(function (a, b) {
        return (Number(a.stage) || 0) - (Number(b.stage) || 0) ||
          (Number(a.level) || 0) - (Number(b.level) || 0) ||
          (Number(a.id) || 0) - (Number(b.id) || 0);
      });
      rows.forEach(function (r, idx) {
        if (r && Number(r.id) > 0) _combatFabaoRank.set(Number(r.id), idx);
      });
    } catch (e) {}
  }
  return _combatFabaoRank.get(Number(cfgId)) || 0;
}

function playerCombatBreakdown(s) {
  const map = {};
  if (!s || typeof s !== "object") return map;
  const p = s.player || {};
  const unitLow = attrUnitCombat(102, 50);
  const unitMid = attrUnitCombat(103, 50);
  const unitSmall = attrUnitCombat(104, 10);

  // 主角基础 + 等级/境界 → 200 Other (Level=1/Realm=2 不在 DisplayCombatSet)
  combatBucketAdd(map, 200, 1500 +
    Math.max(1, combatFiniteNum(p.level, 1)) * 200 +
    Math.max(0, combatFiniteNum(p.realm, 1) - 1) * 150);

  // 仙友：等级3 / 星级15 / 境界36 / 荣誉14 / 天赋技能18 / 专属武器31
  (Array.isArray(s.fairies) ? s.fairies : []).forEach(function (f) {
    if (!f) return;
    combatBucketAdd(map, 3, Math.max(1, combatFiniteNum(f.level, 1)) * 150);
    combatBucketAdd(map, 15, combatFiniteNum(f.star, 1) * 40);
    combatBucketAdd(map, 36, Math.max(0, combatFiniteNum(f.realm, 1) - 1) * 80);
    combatBucketAdd(map, 14, combatFiniteNum(f.honorLvl, 0) * 50);
    combatBucketAdd(map, 18, combatFiniteNum(f.talentUsedTokens, 0) * 30);
    if (combatFiniteNum(f.weaponCfgId, 0) > 0) {
      combatBucketAdd(map, 31, Math.max(1, combatFiniteNum(f.weaponEnhLevel, 1)) * 40);
    }
  });

  // 仙友装备（仅已装备的计入）→ 16 FairyGear
  (Array.isArray(s.gears) ? s.gears : []).forEach(function (g) {
    if (g && combatFiniteNum(g.fairyCfgId, 0) > 0) {
      combatBucketAdd(map, 16,
        Math.max(1, combatFiniteNum(g.level, 1)) * 60 +
        combatFiniteNum(g.star, 0) * 80 +
        combatFiniteNum(g.stage, 0) * 20);
    }
  });

  // 古宝/法器（new_artifact + 旧仙器 artfacts）→ 28 Artifact
  const artifactCfgIds = {};
  (Array.isArray(s.artifacts) ? s.artifacts : []).forEach(function (a) {
    if (!a) return;
    artifactCfgIds[String(Number(a.cfgId) || 0)] = true;
    combatBucketAdd(map, 28, combatFiniteNum(a.star, 1) * 300 + Math.max(0, combatFiniteNum(a.starStage, 0)) * 20);
  });
  if (s.artfacts && typeof s.artfacts === "object" && !Array.isArray(s.artfacts)) {
    Object.keys(s.artfacts).forEach(function (k) {
      const rec = s.artfacts[k];
      if (!rec) return;
      const aid = Number(rec.id !== undefined ? rec.id : k) || 0;
      if (artifactCfgIds[String(aid)]) return;
      combatBucketAdd(map, 28, combatFiniteNum(rec.star, 1) * 300);
    });
  }

  // 灵宠 → 50 Pet
  (Array.isArray(s.pets) ? s.pets : []).forEach(function (pet) {
    if (!pet) return;
    combatBucketAdd(map, 50,
      Math.max(1, combatFiniteNum(pet.level, 1)) * 40 +
      Math.max(0, combatFiniteNum(pet.realm, 1) - 1) * 30);
  });

  // 造化至宝（已激活）→ 42 TreasureToFairy
  (Array.isArray(s.zhibaos) ? s.zhibaos : []).forEach(function (z) {
    if (!z) return;
    const lvl = Math.max(0, combatFiniteNum(z.lvl, 0));
    combatBucketAdd(map, 42, Math.round(unitLow * (1 + lvl)));
  });

  // 古宝图鉴 → 6 Treasure
  if (s.treasureData && typeof s.treasureData === "object") {
    const tList = s.treasureData.list;
    if (tList && typeof tList === "object" && !Array.isArray(tList)) {
      Object.keys(tList).forEach(function (k) {
        const rec = tList[k];
        if (!rec) return;
        const star = Math.max(1, combatFiniteNum(rec.star, 1));
        combatBucketAdd(map, 6, unitSmall + Math.round(unitMid * star));
      });
    }
    const books = s.treasureData.books;
    if (books && typeof books === "object" && !Array.isArray(books)) {
      Object.keys(books).forEach(function (k) {
        if (books[k] !== false && books[k] !== null && books[k] !== undefined) combatBucketAdd(map, 6, unitSmall);
      });
    }
  }

  // 功法/天书经文（Sutra=4 不在 DisplayCombatSet）→ 200 Other
  if (s.sutra && typeof s.sutra === "object") {
    (Array.isArray(s.sutra.list) ? s.sutra.list : []).forEach(function (x) {
      if (!x) return;
      combatBucketAdd(map, 200, Math.max(1, combatFiniteNum(x.starLvl, 1)) * unitSmall);
    });
    if (Array.isArray(s.sutra.wears)) combatBucketAdd(map, 200, s.sutra.wears.length * unitSmall);
  }

  // 主角皮肤（Skin=11 / FairySkin=39 不在 DisplayCombatSet）→ 200 Other
  if (s.skinData && typeof s.skinData === "object") {
    const owned = s.skinData.owned;
    if (owned && typeof owned === "object" && !Array.isArray(owned)) {
      Object.keys(owned).forEach(function (k) {
        const rec = owned[k];
        if (rec === false || rec === null || rec === undefined) return;
        if (rec && typeof rec === "object" && rec.status !== undefined) {
          const st = Number(rec.status);
          if (st !== 1 && st !== 2) return;
        }
        combatBucketAdd(map, 200, unitSmall);
      });
    }
    if (Array.isArray(s.skinData.effectSkinIds)) combatBucketAdd(map, 200, s.skinData.effectSkinIds.length * unitSmall);
  }

  // 仙友传承 → 29 FairyChuanCheng
  if (s.chuanChengData && s.chuanChengData.byType && typeof s.chuanChengData.byType === "object") {
    Object.keys(s.chuanChengData.byType).forEach(function (k) {
      const rec = s.chuanChengData.byType[k];
      if (!rec) return;
      const lv = Math.max(1, combatFiniteNum(rec.lv, 1));
      const storedCp = Math.max(0, combatFiniteNum(rec.cp, 0));
      if (storedCp > 0) combatBucketAdd(map, 29, Math.round(storedCp * 0.05) + lv * unitSmall);
      else combatBucketAdd(map, 29, lv * unitMid * 2 + lv * unitSmall);
    });
  }

  // 本命法宝：等级12 / 宝石19 / 炼化皮肤40
  if (s.fabao && typeof s.fabao === "object") {
    if (combatFiniteNum(s.fabao.cfgId, 0) > 1) {
      const rank = fabaoCombatRank(s.fabao.cfgId);
      combatBucketAdd(map, 12, unitLow +
        Math.max(1, combatFiniteNum(s.fabao.schedule, 1)) * unitSmall +
        Math.max(0, rank) * unitSmall);
    }
    if (Array.isArray(s.fabao.diamonds)) {
      combatBucketAdd(map, 19, s.fabao.diamonds.length * Math.max(1, Math.round(unitSmall / 2)));
    }
    if (s.fabao.skins && typeof s.fabao.skins === "object") {
      combatBucketAdd(map, 40, Object.keys(s.fabao.skins).length * unitSmall);
    }
  }

  // 渡劫状态 → 200 Other
  if (s.dujie && typeof s.dujie === "object" && combatFiniteNum(s.dujie.duJieStatus, 0) > 0) {
    combatBucketAdd(map, 200, unitMid);
  }

  // 宗门建筑 (+模块) → 5 Building
  (Array.isArray(s.buildings) ? s.buildings : []).forEach(function (b) {
    if (!b) return;
    const lv = Math.max(0, combatFiniteNum(b.level, 0));
    if (lv > 0) combatBucketAdd(map, 5, lv * 120);
    if (b.modules && typeof b.modules === "object") {
      let modSum = 0;
      Object.keys(b.modules).forEach(function (k) { modSum += Math.max(0, combatFiniteNum(b.modules[k], 0)); });
      if (modSum > 0) combatBucketAdd(map, 5, modSum * 30);
    }
  });

  // 弟子 → 21 Disciple
  (Array.isArray(s.apprentices) ? s.apprentices : []).forEach(function (a) {
    if (!a) return;
    const rank = discipleRealmRankForCombat(a.realm === undefined ? 1001 : a.realm);
    combatBucketAdd(map, 21, 200 + Math.max(0, rank - 1) * 20);
  });

  // 神通 → 45 RoleShenTong
  if (s.shentong && typeof s.shentong === "object") {
    (Array.isArray(s.shentong.list) ? s.shentong.list : []).forEach(function (x) {
      if (!x) return;
      combatBucketAdd(map, 45, Math.max(1, combatFiniteNum(x.level, 1)) * 80);
    });
    if (Array.isArray(s.shentong.equipped)) {
      const eq = s.shentong.equipped.filter(function (id) { return combatFiniteNum(id, 0) > 0; }).length;
      combatBucketAdd(map, 45, eq * 40);
    }
  }

  // 宗门功法/科技 → 7 Technology
  if (s.technology && typeof s.technology === "object" && s.technology.nodes && typeof s.technology.nodes === "object") {
    let techSum = 0;
    Object.keys(s.technology.nodes).forEach(function (k) {
      const rec = s.technology.nodes[k];
      if (rec && typeof rec === "object") techSum += Math.max(0, combatFiniteNum(rec.level, 0));
    });
    if (techSum > 0) combatBucketAdd(map, 7, techSum * 60);
  }

  // 主角道途 → 48 RolePath
  if (s.playerPath && typeof s.playerPath === "object") {
    const pp = s.playerPath;
    const lv = Math.max(1, combatFiniteNum(pp.level, 1));
    const exp = Math.max(0, combatFiniteNum(pp.exp, 0));
    combatBucketAdd(map, 48, lv * 100 + Math.floor(exp / 100));
  } else {
    // default state (level 1) matches ensurePlayerPathMini so a freshly
    // initialised container never changes the score by itself.
    combatBucketAdd(map, 48, 100);
  }

  return map;
}

function roleCombatMap(s) {
  const map = playerCombatBreakdown(s);
  const out = {};
  // Always emit ALL 28 DisplayCombatSet keys, including explicit 0 values for
  // empty buckets: the client's RoleProtocol.SCRoleCombatResp only calls
  // SetCombat for keys present in CombatDic and never clears mCombatMap, so an
  // omitted key would leave a stale non-zero bucket contributing to
  // GetTotalCombat() forever (e.g. after unequipping the last gear / dismissing
  // all disciples).
  COMBAT_DISPLAY_KEYS.forEach(function (k) {
    const key = String(k);
    const v = Number(map[key]);
    out[key] = Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
  });
  return out;
}

function playerCombatScore(s) {
  if (!s || typeof s !== "object") return 0;
  const map = playerCombatBreakdown(s);
  let total = 0;
  Object.keys(map).forEach(function (k) { total += Number(map[k]) || 0; });
  return Number.isFinite(total) ? Math.max(1, Math.round(total)) : 1;
}

// ---- 角色属性（SCPropInfo / SCPropUpdate）----
// 客户端 TbAttr：1=生命 2=能量 3=攻击 4=防御 5=破防 10=护盾。
// 以服务端权威战力 playerCombatScore() 为基准，并通过 attr_tbattr 的
// assist_value 换算属性投放比例（缺表/异常时回退默认比例），战斗结算、
// 竞技场、域外天魔与面板展示保持同一口径。
function rolePropsObj(s) {
  const combat = Math.max(1, Math.round(playerCombatScore(s)));
  const hpWeight = attrAssistValue(1, 1);
  const atkWeight = attrAssistValue(3, 100);
  const defWeight = attrAssistValue(4, 80);
  const breakWeight = attrAssistValue(5, 80);
  const shieldWeight = attrAssistValue(10, 25);
  const energyBase = Math.max(100, Math.round(attrAssistValue(2, 100)));
  const hp = Math.max(1, Math.round(combat * 12 * (hpWeight / 1)));
  const atk = Math.max(1, Math.round(combat * 0.45 * (atkWeight / 100)));
  const def = Math.max(1, Math.round(combat * 0.22 * (defWeight / 80)));
  // 建筑队列上限：基础 1 + 已解锁的建造队列特权卡（礼包 100904/100905 或道具 27/48 等）。
  const buildingQueue = buildQueue.buildingQueueCount(s, config, Date.now());
  return {
    // 客户端实际面板读的是带阵营后缀的 EAttr：hp_f/atk_f/def_f
    21000: hp,
    22000: atk,
    23000: def,
    // 同时保留基础属性 id（战斗/其它面板用）
    1: hp,
    2: energyBase,
    3: atk,
    4: def,
    5: Math.max(0, Math.round(combat * 0.1 * (breakWeight / 80))),
    10: Math.max(0, Math.round(combat * 0.6 * (shieldWeight / 25))),
    // 建筑队列 / 功法队列（EAttr.building_queue=1002, EAttr.gongfa_queue=4001）：
    // 客户端 BuildingQueuePop 直接读取该属性决定已解锁队列数，默认 0 时会被误判为
    // “队列已满/升级中”；这里必须下发真实解锁数量而不是写死 1。
    1002: buildingQueue,
    4001: 1
  };
}

// 仙子属性（PbFairy.Attrs）：客户端 BuildInfoShentong 读
// GetFairyInfoById(roleFairy).Attrs.Props[21000/22000/23000]。
function fairyAttrsObj(s) {
  const p = rolePropsObj(s);
  return { Props: { 21000: p[21000], 22000: p[22000], 23000: p[23000] } };
}

function monsterBasePower(level) {
  // 700 at level 1 up to 4200 at level 6: low-level nodes are beatable with
  // starter progression, high-level ones need a stronger army (or a retry
  // after a loss weakens the monster).
  return 700 * Math.max(1, Number(level) || 1);
}

function carryCapFor(level) {
  return SLG_TUNING.baseCarry + Math.max(1, Number(level) || 1) * SLG_TUNING.carryPerLevel;
}

function energyCount(s) {
  return Number(s.items[String(SLG_TUNING.energyItemId)]) || 0;
}

// 行军体力 regenerates one point every slg_energy_rise ms up to slg_energy_max.
function applyEnergyRecovery(s, now) {
  const slg = ensureSlg(s);
  const last = Number(slg.energyAt) || now;
  const gained = Math.floor((now - last) / SLG_TUNING.energyRiseMs);
  if (gained <= 0) return false;
  const cur = energyCount(s);
  if (cur < SLG_TUNING.energyMax) {
    addItem(s, SLG_TUNING.energyItemId, Math.min(gained, SLG_TUNING.energyMax - cur));
  }
  slg.energyAt = last + gained * SLG_TUNING.energyRiseMs;
  if (energyCount(s) >= SLG_TUNING.energyMax) slg.energyAt = now;
  return true;
}

function spendEnergy(s, cost) {
  const key = String(SLG_TUNING.energyItemId);
  const have = Number(s.items[key]) || 0;
  if (have < cost) return false;
  s.items[key] = have - cost;
  if (!s.items[key]) delete s.items[key];
  progressTrack.trackItemSpent(s, SLG_TUNING.energyItemId, cost);
  progressTrack.trackStaminaSpent(s, cost);
  return true;
}

function armyLeg(a) {
  if (a.state === "gather") {
    return { startAt: a.gatherStartAt, endAt: a.gatherEndAt, sx: a.toX, sy: a.toY, ex: a.toX, ey: a.toY };
  }
  if (a.state === "return") {
    return { startAt: a.returnStartAt, endAt: a.returnEndAt, sx: a.fromX, sy: a.fromY, ex: a.toX, ey: a.toY };
  }
  return { startAt: a.startAt, endAt: a.arriveAt, sx: a.fromX, sy: a.fromY, ex: a.toX, ey: a.toY };
}

function armyProgressObj(s, a, now) {
  const slg = ensureSlg(s);
  const leg = armyLeg(a);
  const gathering = a.state === "gather";
  const carrying = gathering || a.state === "return";
  let gathered = 0;
  if (gathering) {
    gathered = Math.min(a.carry || 0, Math.floor(((now - leg.startAt) / 1000) * SLG_TUNING.gatherSpeed));
  } else if (carrying) {
    gathered = a.carry || 0;
  }
  return {
    Id: a.id,
    CityId: slg.worldId,
    OwnerId: s.player.roleId,
    StartTime: leg.startAt,
    UpdateTime: now,
    RemainTime: Math.max(0, leg.endAt - now),
    OriginalTotalTime: Math.max(0, leg.endAt - leg.startAt),
    Type: a.type || 1,
    WorkType: a.workType,
    StartX: leg.sx,
    StartY: leg.sy,
    EndX: leg.ex,
    EndY: leg.ey,
    Head: "",
    CurrExploitAmount: gathered,
    MaxExploitAmount: carrying ? a.carry || 0 : 0,
    CurrExploitSpeed: gathering ? SLG_TUNING.gatherSpeed : 0,
    SpeedRatio: 1,
    ResMetaId: a.resMetaId || 0,
    TargetNodeType: a.nodeType || 0,
    TargetNodeId: a.nodeId || 0,
    Vwid: slg.worldId,
    EndTsMillis: leg.endAt,
    PassedDisPercent: 0,
    LastSpeedupTsMillis: leg.startAt,
    Version: 1,
    // Lets the client associate this march with its formation queue (troop
    // sidebar / march dialog) instead of showing an orphan progress entry.
    FightEntity: {
      QueueId: Number(a.formationType) || DEFAULT_FORMATION,
      BattleStatus: 0,
      Combat: playerCombatScore(s),
      CurCombat: playerCombatScore(s),
      ArmyId: a.id,
      QueueType: 0
    }
  };
}

function armyProgressMessage(s, a, now) {
  return { SCArmyProgressUpdate: { Progress: armyProgressObj(s, a, now) } };
}

function pointSize(x, y) {
  return { X: Number(x) || 0, Y: Number(y) || 0, Size: 1 };
}

// MapArmyUpdate is what the map scene renders as a marching token; the
// progress message only feeds the troop lists. Both are sent together.
function mapArmyObj(s, a, now) {
  const leg = armyLeg(a);
  const p = s.player;
  return {
    Id: a.id,
    Type: a.type || 1,
    StartX: leg.sx,
    StartY: leg.sy,
    EndX: leg.ex,
    EndY: leg.ey,
    SpeedRatio: 1,
    RemainTime: Math.max(0, leg.endAt - now),
    TotalTime: Math.max(0, leg.endAt - leg.startAt),
    WorkType: a.workType,
    OwnerId: p.roleId,
    PlayerName: p.name,
    PlayerIcon: "",
    Sex: p.sex || 1,
    ProfessionId: p.professionId || 1,
    OriginalTotalTime: Math.max(0, leg.endAt - leg.startAt),
    EndTime: leg.endAt,
    StartPointSize: pointSize(leg.sx, leg.sy),
    EndPointSize: pointSize(leg.ex, leg.ey),
    FightQueueId: Number(a.formationType) || DEFAULT_FORMATION,
    PassedDisPercent: 0,
    LastSpeedupTsMillis: leg.startAt,
    UpdateTsMillis: now,
    TargetNodeId: a.nodeId || 0,
    TargetNodeType: a.nodeType || 0,
    ServerId: p.serverId,
    MapFairyList: []
  };
}

function mapRouteObj(s, a, now) {
  const leg = armyLeg(a);
  return {
    Id: a.id,
    StartX: leg.sx,
    StartY: leg.sy,
    EndX: leg.ex,
    EndY: leg.ey,
    BattleRelation: 0,
    SpeedRatio: 1,
    ArmyType: a.type || 1,
    StartPointSize: pointSize(leg.sx, leg.sy),
    EndPointSize: pointSize(leg.ex, leg.ey),
    OwnerRoleId: s.player.roleId,
    OriginalTotalTime: Math.max(0, leg.endAt - leg.startAt),
    RemainTime: Math.max(0, leg.endAt - now),
    TotalTime: Math.max(0, leg.endAt - leg.startAt),
    EndTime: leg.endAt,
    WorkType: a.workType,
    PassedDisPercent: 0,
    LastSpeedupTsMillis: leg.startAt,
    UpdateTsMillis: now,
    TargetNodeId: a.nodeId || 0,
    TargetNodeType: a.nodeType || 0
  };
}

function armySceneMessages(s, a, now) {
  return [
    { MapArmyUpdate: mapArmyObj(s, a, now) },
    { MapRouteUpdate: mapRouteObj(s, a, now) },
    armyProgressMessage(s, a, now)
  ];
}

// The client only consumes army updates inside SCNotifySceneMessages (the map
// dispatcher), so every push is wrapped in a scene bundle for Vwid.
function progressPush(s, a, now) {
  return scenePush(s, armySceneMessages(s, a, now));
}

function scenePush(s, messages, delayMs) {
  const slg = ensureSlg(s);
  const frame = {
    name: "SCNotifySceneMessages",
    obj: { Vwid: slg.worldId, Finish: true, messages: messages }
  };
  if (delayMs) frame.delayMs = delayMs;
  return frame;
}

function armyDeletePush(s, a) {
  const slg = ensureSlg(s);
  return scenePush(s, [
    { SCMapArmyDisappear: { Id: a.id } },
    { SCMapRouteDisappear: { Id: a.id } },
    { SCArmyProgressDelete: { Id: a.id, Vwid: slg.worldId } }
  ]);
}

function idleArmyObj(s, formationType) {
  return {
    BuildId: Number(formationType) || DEFAULT_FORMATION,
    FairyIds: {},
    Status: PS_ARMY_STATUS_REST,
    CombatScore: playerCombatScore(s),
    AlertSortId: 0,
    SlgArmyId: 0,
    OrgFairySoldiers: {},
    CurrFairySoldiers: {},
    AfIds: {},
    FaBaoSkin: 0,
    FairyCurrentSkin: {},
    AutoBarrenZoneWar: false
  };
}

function itemListPush(s) {
  return { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } };
}

function slgNodeObj(node) {
  const now = Date.now();
  if (node.type === 3) {
    const total = Math.max(0, Number(node.total) || 0);
    const remain = Math.max(0, Number(node.remain) || 0);
    const owned = !!node.ownerId;
    return {
      Id: node.id,
      X: node.x,
      Y: node.y,
      MapNodeType: 3,
      MapResInfo: {
        MetaId: node.metaId,
        NextRefreshTime: node.deadUntil || 0,
        OwnerId: node.ownerId || 0,
        Name: "",
        GuildSimpleName: "",
        GuildId: 0,
        PlayerIcon: "",
        BeenUsed: owned,
        CreateTime: node.updateTime || now,
        ResReversed: Math.max(0, Math.round(Number(node.used) || 0)),
        UpdateTime: node.updateTime || now,
        CurrExploitSpeed: owned ? SLG_TUNING.gatherSpeed / 60 : 0,
        CurrentGatherAmount: owned ? Math.max(0, Math.round(Number(node.gatherAmount) || 0)) : 0,
        MaxCarry: owned ? carryCapFor(node.level) : 0,
        IsNpcDead: false,
        DisappearTime: node.deadUntil || 0,
        BelongServerId: 0
      }
    };
  }
  return {
    Id: node.id,
    X: node.x,
    Y: node.y,
    MapNodeType: 2,
    MapNpcInfo: {
      MetaId: node.metaId,
      DisappearTime: node.deadUntil || 0,
      OwnerId: node.ownerId || 0,
      NpcAroundNum: 0,
      NpcAroundCoverList: [],
      SoloOwnerRoleId: 0
    }
  };
}

function findSlgNode(s, x, y) {
  const slg = ensureSlg(s);
  return slg.nodes.find(function (n) { return n.x === x && n.y === y; }) || null;
}

function findSlgNodeById(s, id) {
  const slg = ensureSlg(s);
  return slg.nodes.find(function (n) { return Number(n.id) === Number(id); }) || null;
}

function armyObj(s, a) {
  return {
    BuildId: Number(a.formationType) || DEFAULT_FORMATION,
    FairyIds: {},
    Status: PS_ARMY_STATUS_BATTLE,
    CombatScore: playerCombatScore(s),
    AlertSortId: 0,
    SlgArmyId: a.id,
    OrgFairySoldiers: {},
    CurrFairySoldiers: {},
    AfIds: {},
    FaBaoSkin: 0,
    FairyCurrentSkin: {},
    AutoBarrenZoneWar: false,
    SlgArmyProgress: armyProgressObj(s, a, Date.now())
  };
}

function monsterRewards(node) {
  const rows = config.slgMonsters();
  const cfg = rows.find(function (r) { return Number(r.id) === Number(node.metaId); });
  const out = [];
  const list = cfg && Array.isArray(cfg.reward) ? cfg.reward : null;
  if (list && list.length) {
    list.forEach(function (pair) {
      const id = Number(pair && pair[0]);
      const num = Number(pair && pair[1]);
      if (id > 0 && num > 0) out.push({ ItemId: id, ItemNum: num });
    });
  }
  if (!out.length) {
    const lv = Math.max(1, Number(node.level) || 1);
    out.push({ ItemId: 3, ItemNum: 2000 + lv * 1000 });
    out.push({ ItemId: 4, ItemNum: 400 + lv * 200 });
    out.push({ ItemId: SLG_TUNING.energyItemId, ItemNum: 10 });
  }
  return out;
}

function startReturnLeg(s, a, now, fromX, fromY) {
  const city = slgCity(s);
  a.state = "return";
  a.workType = SLG_TUNING.workReturn;
  a.fromX = fromX;
  a.fromY = fromY;
  a.toX = city.x;
  a.toY = city.y;
  a.returnStartAt = now;
  a.returnEndAt = now + marchTravelMs(fromX, fromY, city.x, city.y);
}

function armyCurrentPos(a, now) {
  const leg = armyLeg(a);
  const total = Math.max(1, leg.endAt - leg.startAt);
  const t = Math.max(0, Math.min(1, (now - leg.startAt) / total));
  return {
    x: Math.round(leg.sx + (leg.ex - leg.sx) * t),
    y: Math.round(leg.sy + (leg.ey - leg.sy) * t)
  };
}

function nodeRespawn(node, now, frames, s) {
  delete node.deadUntil;
  node.ownerId = 0;
  node.gatherArmyId = 0;
  node.updateTime = now;
  if (node.type === 3) {
    node.remain = Math.round((Number(node.total) || 0) * 0.3);
    node.used = 0;
    node.gatherAmount = 0;
  } else {
    node.power = monsterBasePower(node.level);
  }
  frames.push(scenePush(s, [{ SCMapNodeUpdate: slgNodeObj(node) }]));
}

// Arrival settlement: gather on a resource node, fight on a monster node, then
// carry whatever was earned back to the city.
function arriveAtNode(s, a, now, frames) {
  const node = findSlgNodeById(s, a.nodeId);
  if (!node || (node.deadUntil && node.deadUntil > now)) {
    // Target vanished while marching: turn around empty-handed.
    startReturnLeg(s, a, now, a.toX, a.toY);
    frames.push(progressPush(s, a, now));
    return;
  }
  if (node.type === 3) {
    // One gather per node: a second army arriving while it is occupied turns
    // back instead of double-counting the reserve.
    if (node.gatherArmyId && Number(node.gatherArmyId) !== Number(a.id)) {
      startReturnLeg(s, a, now, node.x, node.y);
      frames.push(progressPush(s, a, now));
      return;
    }
    const amount = Math.min(Math.max(0, Number(node.remain) || 0), carryCapFor(node.level));
    if (amount <= 0) {
      startReturnLeg(s, a, now, node.x, node.y);
      frames.push(progressPush(s, a, now));
      return;
    }
    a.state = "gather";
    a.workType = SLG_TUNING.workExploiting;
    a.carry = amount;
    a.itemId = Number(node.resType) || 3;
    a.gatherStartAt = now;
    a.gatherEndAt = now + Math.max(1500, Math.ceil((amount / SLG_TUNING.gatherSpeed) * 1000));
    node.ownerId = s.player.roleId;
    node.gatherArmyId = a.id;
    node.gatherAmount = 0;
    node.updateTime = now;
    frames.push(progressPush(s, a, now));
    frames.push(scenePush(s, [{ SCMapNodeUpdate: slgNodeObj(node) }]));
    return;
  }
  // Monster node: resolve the fight, then carry loot home.
  const win = playerCombatScore(s) >= (Number(node.power) || 0);
  frames.push(scenePush(s, [{
    SCMapArmyBattleResultNtf: {
      ArmyId: a.id,
      IsWin: win,
      NodeId: node.id,
      PosX: node.x,
      PosY: node.y
    }
  }]));
  if (win) {
    const rewards = monsterRewards(node);
    a.carryItems = rewards;
    rewards.forEach(function (r) { addItem(s, r.ItemId, r.ItemNum); });
    node.ownerId = s.player.roleId;
    node.deadUntil = now + SLG_TUNING.monsterRespawnMs;
    node.updateTime = now;
    const killedLv = Math.max(1, Number(node.level) || 1);
    if (!s.worldMonsterKills || typeof s.worldMonsterKills !== "object") s.worldMonsterKills = {};
    s.worldMonsterKills[String(killedLv)] = (Number(s.worldMonsterKills[String(killedLv)]) || 0) + 1;
    bumpCounter(s, "worldMonsters", 1);
    const wr = world.data();
    const rallyRec = wr && wr.rallies ? wr.rallies[String(a.id)] : null;
    if (rallyRec && Number(rallyRec.leaderRoleId) === Number(s.player.roleId)) {
      progressTrack.bump(s, "rallyMonsterWins", 1);
    }
    const monsterChanged = evaluateTasks(s);
    frames.push(scenePush(s, [{ SCMapNodeDisappear: { Id: node.id } }]));
    frames.push(itemListPush(s));
    const monsterPush = taskChangedPush(s, monsterChanged);
    if (monsterPush) frames.push(monsterPush);
  } else {
    // A failed assault weakens the monster so a stronger army can finish it.
    node.power = Math.max(200, Math.floor((Number(node.power) || 0) * 0.85));
    node.updateTime = now;
    frames.push(scenePush(s, [{ SCMapNodeUpdate: slgNodeObj(node) }]));
  }
  startReturnLeg(s, a, now, node.x, node.y);
  frames.push(progressPush(s, a, now));
}

function finishReturn(s, a, now, frames) {
  if (a.carry > 0 && a.itemId) {
    addItem(s, a.itemId, a.carry);
    frames.push(itemListPush(s));
  }
  frames.push(armyDeletePush(s, a));
  // Reset the march queue so the client can send this formation out again.
  frames.push({
    name: "SCArmyInfoListResp",
    obj: {
      RoleId: s.player.roleId,
      ArmyInfoList: [idleArmyObj(s, a.formationType)],
      SpyOnArmyList: [],
      BattleFieldType: 0
    }
  });
}

// Recall settles whatever the army already earned and sends it home.
function recallArmy(s, a, now, frames) {
  if (a.state === "gather") {
    const gathered = Math.min(
      a.carry || 0,
      Math.floor(((now - a.gatherStartAt) / 1000) * SLG_TUNING.gatherSpeed)
    );
    const node = findSlgNodeById(s, a.nodeId);
    if (node) {
      node.remain = Math.max(0, (Number(node.remain) || 0) - gathered);
      node.used = (Number(node.used) || 0) + gathered;
      node.ownerId = 0;
      node.gatherArmyId = 0;
      node.gatherAmount = 0;
      node.updateTime = now;
      if (node.remain <= 0) {
        node.deadUntil = now + SLG_TUNING.resourceRespawnMs;
        frames.push(scenePush(s, [{ SCMapNodeDisappear: { Id: node.id } }]));
      } else {
        frames.push(scenePush(s, [{ SCMapNodeUpdate: slgNodeObj(node) }]));
      }
    }
    a.carry = gathered;
    startReturnLeg(s, a, now, a.toX, a.toY);
    frames.push(progressPush(s, a, now));
    return true;
  }
  if (a.state === "march") {
    const pos = armyCurrentPos(a, now);
    a.carry = 0;
    startReturnLeg(s, a, now, pos.x, pos.y);
    frames.push(progressPush(s, a, now));
    return true;
  }
  return false;
}

function speedUpArmy(a, now) {
  if (a.state === "march") {
    const pos = armyCurrentPos(a, now);
    const remain = Math.max(0, a.arriveAt - now);
    a.arriveAt = now + Math.max(1000, Math.floor(remain / 2));
    a.fromX = pos.x;
    a.fromY = pos.y;
    a.startAt = now;
    return true;
  }
  if (a.state === "gather") {
    const remain = Math.max(0, a.gatherEndAt - now);
    a.gatherEndAt = now + Math.max(500, Math.floor(remain / 2));
    return true;
  }
  if (a.state === "return") {
    const pos = armyCurrentPos(a, now);
    const remain = Math.max(0, a.returnEndAt - now);
    a.returnEndAt = now + Math.max(1000, Math.floor(remain / 2));
    a.fromX = pos.x;
    a.fromY = pos.y;
    a.returnStartAt = now;
    return true;
  }
  return false;
}

// Advances every army and respawn timer to `now`. Returns the frames that must
// be pushed to the client; called by request handlers and by the server tick.
function advanceArmies(s, now) {
  const slg = ensureSlg(s);
  const frames = [];
  let changed = false;

  if (applyEnergyRecovery(s, now)) changed = true;

  slg.nodes.forEach(function (node) {
    if (node.deadUntil && node.deadUntil <= now) {
      nodeRespawn(node, now, frames, s);
      changed = true;
    }
  });

  const keep = [];
  slg.armies.forEach(function (a) {
    if (a.state === "march" && now >= a.arriveAt) {
      arriveAtNode(s, a, now, frames);
      changed = true;
    } else if (a.state === "gather" && now >= a.gatherEndAt) {
      const node = findSlgNodeById(s, a.nodeId);
      if (node) {
        node.remain = Math.max(0, (Number(node.remain) || 0) - (a.carry || 0));
        node.used = (Number(node.used) || 0) + (a.carry || 0);
        node.ownerId = 0;
        node.gatherArmyId = 0;
        node.gatherAmount = 0;
        node.updateTime = now;
        if (node.remain <= 0) {
          node.deadUntil = now + SLG_TUNING.resourceRespawnMs;
          frames.push(scenePush(s, [{ SCMapNodeDisappear: { Id: node.id } }]));
        } else {
          frames.push(scenePush(s, [{ SCMapNodeUpdate: slgNodeObj(node) }]));
        }
      }
      startReturnLeg(s, a, now, a.toX, a.toY);
      frames.push(progressPush(s, a, now));
      changed = true;
    }
    if (a.state === "return" && now >= a.returnEndAt) {
      finishReturn(s, a, now, frames);
      changed = true;
      return;
    }
    keep.push(a);
  });
  if (keep.length !== slg.armies.length) slg.armies = keep;

  if (changed) store.save();
  return frames;
}

function tick() {
  try {
    if (typeof cross !== "undefined" && cross && typeof cross.tickWorld === "function") cross.tickWorld();
  } catch (e) {}
  const s = store.get();
  if (!s) return [];
  const now = Date.now();
  const frames = [];
  // 免费试用/限时队列特权到期后，主动下发 SCPropUpdate 与特权卡通知，
  // 避免客户端保留试用期的 building_queue 数值直到刷新页面。
  const exp = buildQueue.markQueueExpiries(s, config, now);
  if (exp.changed) {
    store.save();
    if (social && typeof social.privilegeNotify === "function") {
      frames.push({ name: "SCPrivilegeCardInfoNotify", obj: social.privilegeNotify(s, "") });
    }
    frames.push({ name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } });
  }
  // Snapshot HUD state before passive progression (building settlement + SLG
  // energy recovery may both change resources / combat power).
  const hudBefore = hudSnapshot(s);
  const capture = { state: s, autoApprentices: [] };
  activeAutoConvertCapture = capture;
  let completed = [];
  let armyFrames = [];
  try {
    completed = settleExpiredBuildings(s, now);
    if (s.slg) armyFrames = advanceArmies(s, now) || [];
  } finally {
    activeAutoConvertCapture = null;
  }
  if (completed.length) {
    settleBuildingFrames(s, completed, true).forEach(function (f) { frames.push(f); });
  }
  const addedDisciples = (capture.autoApprentices || []).filter(function (d) {
    return d && (s.apprentices || []).indexOf(d) >= 0;
  });
  if (addedDisciples.length) frames.push(autoApprenticeUpdateFrame(s, addedDisciples));
  hudDiffFrames(s, hudBefore).forEach(function (f) { frames.push(f); });
  if (armyFrames.length) frames.push.apply(frames, armyFrames);
  return frames;
}

function nextArmyId(slg, now) {
  let id = now % 1000000000;
  while (slg.armies.some(function (a) { return Number(a.id) === id; })) {
    id = (id + 1) % 1000000000;
  }
  return id;
}

// Shared implementation for CSArmyGoToBattleReq / CSArmySetout. Travel and the
// whole march settlement happen server-side; the response only acknowledges the
// departure, the outcome arrives later as progress/scene pushes.
function worldMarch(ctx, body, defaultType) {
  const s = store.get();
  const slg = ensureSlg(s);
  const now = Date.now();
  const b = body || {};
  const out = advanceArmies(s, now);

  let node = null;
  if (Number(b.TargetPersistId) > 0) node = findSlgNodeById(s, b.TargetPersistId);
  if (!node && Number(b.NodeId) > 0) node = findSlgNodeById(s, b.NodeId);
  if (!node) {
    const tx = Number.isFinite(Number(b.TargetX)) ? Number(b.TargetX) : (Number.isFinite(Number(b.X)) ? Number(b.X) : NaN);
    const ty = Number.isFinite(Number(b.TargetY)) ? Number(b.TargetY) : (Number.isFinite(Number(b.Y)) ? Number(b.Y) : NaN);
    if (Number.isFinite(tx) && Number.isFinite(ty)) node = findSlgNode(s, tx, ty);
  }

  const armyType = Number(b.ArmyType) || Number(b.SetoutType) || defaultType || 1;
  const respName = defaultType === 2 ? "SCArmySetout" : "SCArmyGoToBattleResp";
  // Reinforce / garrison another player's city (role-city assist): the request
  // carries the target RoleId instead of a resource node.
  const assistTargetId = Number(b.RoleId) || 0;
  if (assistTargetId > 0 && assistTargetId !== Number(s.player.roleId)) {
    if (!spendEnergy(s, SLG_TUNING.energyCost)) {
      out.push({ name: respName, obj: { RoleId: s.player.roleId, ArmyInfoList: [], ArmyType: armyType, BattleFieldType: 0 } });
      out.push(itemListPush(s));
      return out;
    }
    appendTaskChanges(s, out);
    const targetEntry = realRoleById(assistTargetId);
    const targetState = targetEntry ? targetEntry.state : null;
    const tslg = targetState ? (targetState.slg || {}) : {};
    const originX2 = Number(slg.x) || slg.homeX;
    const originY2 = Number(slg.y) || slg.homeY;
    const tx2 = Number(tslg.x) || 15;
    const ty2 = Number(tslg.y) || 15;
    const travel2 = marchTravelMs(originX2, originY2, tx2, ty2);
    const ws = world.data();
    if (!Array.isArray(ws.assist[String(assistTargetId)])) ws.assist[String(assistTargetId)] = [];
    const assistArmyId = world.nextId();
    const rec = {
      armyId: assistArmyId,
      targetRoleId: Number(assistTargetId),
      helperRoleId: Number(s.player.roleId),
      helperName: s.player.name || "",
      startTime: now,
      arriveAt: now + travel2,
      endTime: now + travel2,
      totalTime: travel2,
      vwid: Number(slg.worldId) || 1,
      battlefieldType: Number(b.BattleFieldType) || 0,
      x: originX2,
      y: originY2,
      tx: tx2,
      ty: ty2,
      combat: playerCombatScore(s)
    };
    ws.assist[String(assistTargetId)].push(rec);
    world.save();
    store.save();
    out.push({
      name: respName,
      obj: {
        RoleId: s.player.roleId,
        ArmyInfoList: [{
          BuildId: Number(b.FormationType) || DEFAULT_FORMATION,
          FairyIds: {},
          Status: PS_ARMY_STATUS_BATTLE,
          CombatScore: rec.combat,
          AlertSortId: 0,
          SlgArmyId: assistArmyId,
          OrgFairySoldiers: {},
          CurrFairySoldiers: {},
          AfIds: {},
          FaBaoSkin: 0,
          FairyCurrentSkin: {},
          AutoBarrenZoneWar: false
        }],
        ArmyType: armyType,
        RallyTypeId: 0,
        BattleFieldType: rec.battlefieldType,
        RoleId: s.player.roleId
      }
    });
    out.push(itemListPush(s));
    return out;
  }
  // Joining a guild rally on the shared world map: the target node may not
  // exist in this player's local node snapshot, so trust the rally record.
  if (!node && b.RallyParams && Number(b.RallyParams.LeaderArmyId) > 0) {
    const rallyRec = world.data().rallies[String(Number(b.RallyParams.LeaderArmyId))];
    if (rallyRec) {
      node = {
        id: rallyRec.nodeId,
        x: rallyRec.targetX,
        y: rallyRec.targetY,
        type: rallyRec.targetNodeType || 1,
        metaId: rallyRec.targetNodeMetaId || 0
      };
    }
  }
  const dead = node && node.deadUntil && node.deadUntil > now;
  if (!node || dead) {
    out.push({
      name: respName,
      obj: {
        RoleId: s.player.roleId,
        ArmyInfoList: [],
        ArmyType: armyType,
        BattleFieldType: 0
      }
    });
    return out;
  }
  // 行军体力不足：直接拒绝（不再自动补满救济）。
  if (!spendEnergy(s, SLG_TUNING.energyCost)) {
    // 行军体力不足：拒绝出征并回推真实体力，客户端会提示补充。
    out.push({
      name: respName,
      obj: {
        RoleId: s.player.roleId,
        ArmyInfoList: [],
        ArmyType: armyType,
        BattleFieldType: 0
      }
    });
    out.push(itemListPush(s));
    return out;
  }
  appendTaskChanges(s, out);

  const originX = Number(slg.x) || slg.homeX;
  const originY = Number(slg.y) || slg.homeY;
  const travel = marchTravelMs(originX, originY, node.x, node.y);
  const army = {
    id: nextArmyId(slg, now),
    // CSArmySetout has no FormationType field in proto; only CSArmyGoToBattleReq does.
    formationType: (defaultType === 2 ? 0 : Number(b.FormationType)) || DEFAULT_FORMATION,
    fromX: originX,
    fromY: originY,
    toX: node.x,
    toY: node.y,
    nodeId: node.id,
    nodeType: node.type,
    resMetaId: node.metaId,
    type: armyType,
    state: "march",
    workType: SLG_TUNING.workSetout,
    startAt: now,
    arriveAt: now + travel,
    totalTime: travel
  };
  slg.armies.push(army);

  // Rally (集结): create a new rally when no LeaderArmyId is supplied, or
  // join an existing guild rally when LeaderArmyId / RallyId points at one.
  let rallyCreatedType = 0;
  const rp = b.RallyParams || (Number(b.RallyId) > 0 ? { LeaderArmyId: Number(b.RallyId), WaitingTimeMinute: 5 } : null);
  if (rp) {
    const wsr = world.data();
    const leaderId = Number(rp.LeaderArmyId) || 0;
    if (leaderId > 0 && wsr.rallies[String(leaderId)]) {
      const rrec = wsr.rallies[String(leaderId)];
      if (!Array.isArray(rrec.joined)) rrec.joined = [];
      if (!rrec.joined.some(function (m) { return Number(m.roleId) === Number(s.player.roleId); })) {
        rrec.joined.push({
          armyId: army.id,
          roleId: Number(s.player.roleId),
          name: s.player.name || "",
          marchStartMs: now,
          arriveAt: now + travel,
          vwid: Number(slg.worldId) || 1
        });
      }
      army.rallyLeaderArmyId = leaderId;
      rallyCreatedType = Number(rrec.rallyTypeId) || 1;
      world.save();
    } else if (leaderId <= 0) {
      wsr.rallies[String(army.id)] = {
        armyId: army.id,
        leaderRoleId: Number(s.player.roleId),
        leaderName: s.player.name || "",
        leaderGuildId: s.guild ? Number(s.guild.id) || 0 : 0,
        leaderGuildName: s.guild ? (s.guild.name || "") : "",
        leaderServerId: Number(s.player.serverId) || 1,
        rallyTypeId: Number(b.ArmyType) || 1,
        workType: Number(b.ArmyType) || 1,
        x: originX,
        y: originY,
        targetX: node.x,
        targetY: node.y,
        nodeId: node.id,
        targetNodeType: node.type,
        targetNodeMetaId: node.metaId || 0,
        vwid: Number(slg.worldId) || 1,
        startTs: now,
        waitMs: Math.max(1, Number(rp.WaitingTimeMinute) || 5) * 60000,
        arriveAt: now + travel,
        maxTeamCount: 5,
        joined: [{
          armyId: army.id,
          roleId: Number(s.player.roleId),
          name: s.player.name || "",
          marchStartMs: now,
          arriveAt: now + travel,
          vwid: Number(slg.worldId) || 1
        }]
      };
      rallyCreatedType = Number(b.ArmyType) || 1;
      world.save();
    }
  }

  if (defaultType === 2) {
    out.push({
      name: "SCArmySetout",
      obj: {
        Id: army.id,
        SubId: 0,
        SetoutType: Number(b.SetoutType) || 1,
        TimeMetaId: "",
        BodyContext: "",
        ChatShareParam: ""
      }
    });
  } else {
    out.push({
      name: "SCArmyGoToBattleResp",
      obj: {
        ArmyInfoList: [armyObj(s, army)],
        ArmyType: armyType,
        RallyTypeId: rallyCreatedType,
        BattleFieldType: 0,
        RoleId: s.player.roleId
      }
    });
  }
  out.push(progressPush(s, army, now));
  out.push(itemListPush(s));
  store.save();
  return out;
}

const ARENA_BOTS = [
  { roleId: 90001, name: "云中客", power: 1200 },
  { roleId: 90002, name: "青莲剑客", power: 5200 },
  { roleId: 90003, name: "无名散修", power: 12800 }
];

function arenaSelfObj(s) {
  const a = s.arena || { score: 1000, rank: 1 };
  const score = Number.isFinite(Number(a.score)) ? Number(a.score) : 1000;
  const rank = Number.isFinite(Number(a.rank)) && Number(a.rank) > 0 ? Number(a.rank) : 1;
  return {
    RoleId: s.player.roleId,
    ServerId: s.player.serverId,
    Name: s.player.name,
    Icon: "",
    Score: score,
    Rank: rank
  };
}

function arenaBotObj(s, bot, index) {
  const self = arenaSelfObj(s);
  return {
    RoleId: bot.roleId,
    ServerId: s.player.serverId,
    Name: bot.name,
    Icon: "",
    Score: Math.max(0, (Number(self.Score) || 1000) - 50 * (index + 1)),
    Rank: (Number(self.Rank) || 1) + index + 1
  };
}

function arenaMembersObj(s) {
  return [arenaSelfObj(s)].concat(ARENA_BOTS.map(function (b, i) { return arenaBotObj(s, b, i); }));
}

function shopInfoObj(s, shop) {
  const f = config.fangshi();
  const bought = s.shopBought[shop.id] || {};
  const items = {};
  (f.waresByShop.get(shop.id) || []).forEach(function (w) {
    if (w.show_judge === false) return;
    items[w.id] = Number(bought[w.id]) || 0;
  });
  return {
    ShopId: shop.id,
    Items: items,
    LastUpdateTime: Date.now(),
    RefreshCount: Number(s.shopRefresh[shop.id]) || 0
  };
}

function shopInfosObj(s) {
  const f = config.fangshi();
  return f.shops
    .filter(function (sh) { return sh.show !== false; })
    .map(function (sh) { return shopInfoObj(s, sh); });
}

let gearCfgCache = null;
let gearEnhCache = null;
let gearForgeCache = null;

function gearCfgById(cfgId) {
  if (!gearCfgCache) {
    gearCfgCache = new Map();
    (config.table("fairygear_tbfairygear") || []).forEach(function (r) {
      gearCfgCache.set(Number(r.id), r);
    });
    (config.rawTable("godgear_tbgear") || []).forEach(function (r) {
      if (!gearCfgCache.has(Number(r.id))) gearCfgCache.set(Number(r.id), r);
    });
  }
  return gearCfgCache.get(Number(cfgId)) || null;
}

function gearEnhRows(groupId) {
  if (!gearEnhCache) {
    gearEnhCache = new Map();
    (config.table("fairygear_tbfairygearenhance") || []).forEach(function (r) {
      const k = Number(r.groupid);
      if (!gearEnhCache.has(k)) gearEnhCache.set(k, []);
      gearEnhCache.get(k).push(r);
    });
    gearEnhCache.forEach(function (list) { list.sort(function (a, b) { return Number(a.level) - Number(b.level); }); });
  }
  return gearEnhCache.get(Number(groupId)) || [];
}

function gearEnhRow(groupId, level) {
  const rows = gearEnhRows(groupId);
  return rows.find(function (r) { return Number(r.level) === Number(level); }) || null;
}

function gearForgeRows(groupId) {
  if (!gearForgeCache) {
    gearForgeCache = new Map();
    (config.table("fairygear_tbfairygearforge") || []).forEach(function (r) {
      const k = Number(r.groupid);
      if (!gearForgeCache.has(k)) gearForgeCache.set(k, []);
      gearForgeCache.get(k).push(r);
    });
  }
  return gearForgeCache.get(Number(groupId)) || [];
}

function gearForgeRow(groupId, star, stage) {
  return gearForgeRows(groupId).find(function (r) {
    return Number(r.star) === Number(star) && Number(r.stage) === Number(stage);
  }) || null;
}

function gearLevel(g) {
  const n = Number(g && g.level);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

function gearAttrsFor(g) {
  const props = {};
  const cfg = gearCfgById(g.cfgId);
  if (!cfg) return { props: props, combat: 0 };
  const addPairs = function (list) {
    (Array.isArray(list) ? list : []).forEach(function (p) {
      if (!Array.isArray(p)) return;
      const k = Number(p[0]);
      const v = Number(p[1]);
      if (k > 0 && Number.isFinite(v)) props[k] = (props[k] || 0) + v;
    });
  };
  const enhRows = gearEnhRows(cfg.enhanceGroup);
  if (enhRows.length) {
    const lv = gearLevel(g);
    const row = gearEnhRow(cfg.enhanceGroup, lv) || enhRows[Math.min(lv, enhRows.length - 1)];
    if (row) addPairs(row.attr);
  }
  if (Number(cfg.forgeGroup) > 0) {
    const frow = gearForgeRow(cfg.forgeGroup, g.star || 0, g.stage || 0);
    if (frow) addPairs(frow.attr);
  }
  let combat = 0;
  Object.keys(props).forEach(function (k) { combat += Math.abs(Number(props[k]) || 0); });
  return { props: props, combat: Math.round(combat) };
}

function gearListObj(s) {
  return (s.gears || []).map(function (g) {
    return gearObj(g);
  });
}

function gear3ListObj(s) {
  return (s.gears || []).map(function (g) {
    const at = gearAttrsFor(g);
    return {
      Uid: g.uid,
      CfgId: g.cfgId,
      Exp: 0,
      ForgeLevel: gearLevel(g),
      Locked: false,
      FairyCfgId: g.fairyCfgId || 0,
      Combat: at.combat
    };
  });
}

function gearObj(g) {
  const at = gearAttrsFor(g);
  return {
    Uid: g.uid,
    CfgId: g.cfgId,
    Level: gearLevel(g),
    ForgeStar: g.star || 0,
    ForgeStage: g.stage || 0,
    Attrs: { Props: at.props },
    AttrDetails: {},
    Combat: at.combat
  };
}

let artifactStarCache = null;
function artifactStarRows(cfgId) {
  if (!artifactStarCache) {
    artifactStarCache = new Map();
    (config.table("new_artifact_star_tbnewartifactstar") || []).forEach(function (r) {
      const k = Number(r.group_id);
      if (!artifactStarCache.has(k)) artifactStarCache.set(k, []);
      artifactStarCache.get(k).push(r);
    });
  }
  return artifactStarCache.get(Number(cfgId)) || [];
}

function artifactStarRow(cfgId, star, stage) {
  return artifactStarRows(cfgId).find(function (r) {
    return Number(r.star) === Number(star) && Number(r.stage) === Number(stage);
  }) || null;
}

function artifactStruct(a) {
  const row = artifactStarRow(a.cfgId, a.star || 1, a.starStage || 0);
  const props = {};
  const addList = function (list, target) {
    (Array.isArray(list) ? list : []).forEach(function (p) {
      if (!Array.isArray(p)) return;
      const k = Number(p[0]);
      const v = Number(p[1]);
      if (k > 0 && Number.isFinite(v)) target[k] = (target[k] || 0) + v;
    });
  };
  const basic = {};
  const all = {};
  if (row) {
    addList(row.attr_basic, basic);
    addList(row.attr_all, all);
  }
  const skills = {};
  if (row) {
    if (Number(row.skill_1) > 0) skills["1"] = Number(row.skill_1);
    if (Number(row.skill_2) > 0) skills["2"] = Number(row.skill_2);
  }
  return {
    CfgId: Number(a.cfgId),
    StarNum: Number(a.star) || 1,
    StarStage: Number(a.starStage) || 0,
    Skills: skills,
    OwnAttrs: { Props: basic },
    ToFairyAllAttrDic: { Props: all },
    ToFairyQueueAttrDic: { Props: {} },
    Combat: row ? (Number(row.power) || 0) : 0
  };
}

function artifactListObj(s) {
  return (s.artifacts || []).map(artifactStruct);
}

function apprenticeObj(a, work) {
  const row = discipleConfigById(a.configId);
  return {
    Id: a.id,
    Image: "",
    Name: a.name,
    NameID: effectiveDiscipleNameId(a, row),
    Outward: effectiveDiscipleOutward(a, row),
    ConfigID: a.configId,
    Age: a.age || 18,
    BuildingID: a.buildingId || 0,
    CreateTime: a.createTime || 0,
    DeathTime: Number(a.deathTime) || 0,
    DeleteTime: 0,
    Attrs: Array.isArray(a.attrs) ? a.attrs.map(Number) : [],
    Recruit: 0,
    ShowAttrCount: 0,
    WorkingBuildingID: work ? Number(work.buildingId) || 0 : 0,
    WorkingPosIndex: work ? Number(work.posIndex) || 0 : 0,
    Potential: a.potential || 0,
    Produce: a.produce || 0,
    Manage: a.manage || 0,
    Outdoor: a.outdoor || 0,
    Lifetime: a.lifetime || 100,
    Exp: a.exp || 0,
    Realm: a.realm || 0,
    Ability: a.ability || 0,
    Species: a.species || 1,
    LingGen: a.lingGen || 0,
    IsImmortal: !!a.isImmortal,
    XisuiResult: a.xisuiResult && typeof a.xisuiResult === "object" ? Object.assign({}, a.xisuiResult) : {},
    PendingAttrs: Array.isArray(a.pendingAttrs) ? a.pendingAttrs.map(Number) : []
  };
}

let buildingLevelUpRowsCache = null;
let buildingModuleRowsCache = null;
function attrEffectValue(effect, attrId) {
  if (!Array.isArray(effect)) return 0;
  let v = 0;
  effect.forEach(function (p) {
    if (Array.isArray(p) && Number(p[0]) === Number(attrId)) v += Number(p[1]) || 0;
  });
  return v;
}
function apprenticeCapacity(s) {
  // Mirror BuildData.GetCurMaxAvailableDiscipleNum: sum effect[dizi_num=1001]
  // from each building's TbBuildingV2LevelUp row plus its module-level effects.
  if (!buildingLevelUpRowsCache) buildingLevelUpRowsCache = config.table("buildingv2_tbbuildingv2levelup") || [];
  if (!buildingModuleRowsCache) buildingModuleRowsCache = config.table("buildingv2_tbbuildingv2module") || [];
  let cap = 0;
  (s.buildings || []).forEach(function (b) {
    const sys = config.buildingSystem(b.id);
    if (!sys) return;
    const type = Number(sys.type) || 0;
    const lv = Number(b.level) || 0;
    const row = buildingLevelUpRowsCache.find(function (r) {
      return Number(r.type) === type && (Number(r.lvl) % 100) === lv;
    });
    if (!row) return;
    let v = attrEffectValue(row.effect, 1001);
    const mods = b.modules || {};
    if (Array.isArray(row.module)) {
      for (let i = 0; i + 1 < row.module.length; i += 2) {
        const mt = Number(row.module[i]);
        const cur = Number(mods[String(mt)]) || 0;
        const mr = buildingModuleRowsCache.find(function (m) {
          return Number(m.type) === mt && Number(m.lvl) === cur;
        });
        if (mr) v += attrEffectValue(mr.effect, 1001);
      }
    }
    cap += v;
  });
  return Math.max(0, cap);
}

let recruitCfgIdsCache = null;
function recruitCandidateConfigIds() {
  if (!recruitCfgIdsCache) {
    const rows = config.table("disciple_tbdisciple") || [];
    let ids = rows.filter(function (r) {
      const id = Number(r.id) || 0;
      const color = Number(r.color) || 1;
      return id >= 10001 && id < 20000 && color >= 1 && color <= 3 && !r.only;
    }).map(function (r) { return Number(r.id); });
    if (!ids.length) ids = rows.map(function (r) { return Number(r.id); }).filter(function (n) { return n > 0; });
    recruitCfgIdsCache = ids;
  }
  return recruitCfgIdsCache;
}

// TbConstant.disciple_queue_volume = 2 waiting candidates at the spirit-root
// stele (8001). The client treats SCApprenticeInfo/SCApprenticeUpdate's
// BuildingLastCreateTime as the absolute millisecond timestamp when the NEXT
// batch of candidates arrives (DiscipleMountainGatePureComp countdown/toast).
function recruitQueueVolume() {
  const row = config.constant() || {};
  const n = Math.floor(Number(row.disciple_queue_volume) || 0);
  return n > 0 ? n : 2;
}

function recruitRefreshCycleSec(index) {
  const row = config.constant() || {};
  const cycles = Array.isArray(row.disciple_refresh_cycle) && row.disciple_refresh_cycle.length
    ? row.disciple_refresh_cycle
    : [800, 500, 700, 1000, 1200, 2400, 3600, 7200, 86400];
  const idx = Math.max(0, Math.min(cycles.length - 1, Math.floor(Number(index) || 0)));
  const sec = Number(cycles[idx]);
  return Number.isFinite(sec) && sec > 0 ? sec : 800;
}

function recruitRefreshDayKey(now) {
  return new Date(now || Date.now()).toISOString().slice(0, 10);
}

function hasRecruitStele(s) {
  return !!(s && Array.isArray(s.buildings) && s.buildings.some(function (b) {
    return Number(b.id) === 8001 && (Number(b.level) || 0) >= 1;
  }));
}

// The client expects BuildingLastCreateTime to be an absolute millisecond Unix
// timestamp of when the NEXT batch arrives (GameUtils.ServerTime is also ms).
// When the spirit-root stele (8001) is not built yet, -1 is the client's
// sentinel for "no countdown / do not auto-poll". 0/past/seconds values would
// cause DiscipleMountainGatePureComp to immediately query forever.
function recruitDeadlineForOutput(s) {
  if (!hasRecruitStele(s)) return -1;
  const raw = Number(s && s.buildingLastCreateTime);
  if (!Number.isFinite(raw) || raw <= 0 || raw < 1e11) return 0;
  return raw;
}

// Migrate legacy saves whose lingGen stored the 1..7 TbDiscipleLinggen enum
// (pool.linggen) instead of the attr_pool_id expected by client
// DiscipleInfoData.GetLingGenCfg (TbDiscipleAttrPool.get(t.LingGen)).
function repairLegacyLingGenPoolId(a, row) {
  const cur = Number(a && a.lingGen) || 0;
  if (cur > 0 && discipleAttrPoolById(cur)) return cur;
  if (cur >= 1 && cur <= 7) {
    const pairs = row && Array.isArray(row.attr_pool) ? row.attr_pool : [];
    for (let i = 0; i < pairs.length; i++) {
      const pid = Number(Array.isArray(pairs[i]) ? pairs[i][0] : pairs[i]) || 0;
      const pool = pid > 0 ? discipleAttrPoolById(pid) : null;
      if (pool && Number(pool.linggen) === cur) return pid;
    }
    const pools = config.table("disciple_tbdiscipleattrpool") || [];
    let fallback = 0;
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i];
      if (!p || Number(p.linggen) !== cur) continue;
      const pid = Number(p.attr_pool_id) || 0;
      if (pid > 0 && !fallback) fallback = pid;
      if (pid > 0 && Array.isArray(p.attr_group) && p.attr_group.length) return pid;
    }
    return fallback;
  }
  if (cur <= 0 && row && Array.isArray(row.attr_pool)) {
    for (let i = 0; i < row.attr_pool.length; i++) {
      const pair = row.attr_pool[i];
      const pid = Number(Array.isArray(pair) ? pair[0] : pair) || 0;
      if (pid > 0 && discipleAttrPoolById(pid)) return pid;
    }
  }
  return cur;
}

function recruitCandidateNameKey(cand, row) {
  const cfg = row || discipleConfigById(cand && cand.configId);
  if (cfg && Number(cfg.type) === 2) {
    const nid = Number(cand && cand.nameId) || 0;
    if (nid > 0) {
      const fullName = discipleNameFullMap().get(nid);
      if (fullName) return "name:" + fullName;
      return "nid:" + nid;
    }
  }
  const locName = cfg ? discipleLocalizedName(cfg.name, String(cfg.name || "")) : "";
  return "name:" + (locName || ("cfg:" + Number(cand && cand.configId) + ":" + Number(cand && cand.nameId) || 0));
}

function recruitCandidateAttrSignature(cand) {
  const attrs = (Array.isArray(cand && cand.attrs) ? cand.attrs : [])
    .map(Number)
    .filter(function (n) { return n > 0; })
    .sort(function (a, b) { return a - b; });
  return (Number(cand && cand.lingGen) || 0) + "|" + (Number(cand && cand.realm) || 0) + "|" + attrs.join(",");
}

// Keeps the daily refresh counter (client: total_disciple_refresh +
// disciple_refresh_times) and migrates legacy saves whose
// buildingLastCreateTime used to be a past "last generated" stamp or seconds.
function normalizeRecruitSchedule(s, now) {
  if (!s || typeof s !== "object") return false;
  const ts = now || Date.now();
  let changed = false;
  if (!Array.isArray(s.buildingApprentices)) { s.buildingApprentices = []; changed = true; }
  if (!s.counters || typeof s.counters !== "object") { s.counters = {}; changed = true; }
  let rawDeadline = Number(s.buildingLastCreateTime);
  if (!Number.isFinite(rawDeadline)) { rawDeadline = 0; s.buildingLastCreateTime = 0; changed = true; }
  if (typeof s.discipleRefreshDay !== "string") { s.discipleRefreshDay = ""; changed = true; }
  if (!Number.isFinite(Number(s.discipleRefreshCount)) || Number(s.discipleRefreshCount) < 0) {
    s.discipleRefreshCount = 0;
    changed = true;
  }
  const today = recruitRefreshDayKey(ts);
  const legacyDay = !s.discipleRefreshDay;
  const legacySecondsStamp = rawDeadline > 0 && rawDeadline < 1e11;
  const stele = hasRecruitStele(s);
  if (legacyDay) {
    s.discipleRefreshDay = today;
    s.discipleRefreshCount = 0;
    if (stele) {
      if (s.buildingApprentices.length > 0) {
        s.buildingLastCreateTime = ts + recruitRefreshCycleSec(0) * 1000;
      } else if (rawDeadline > ts && rawDeadline >= 1e11) {
        // Already a valid future ms deadline: keep it instead of bypassing it.
        s.buildingLastCreateTime = rawDeadline;
      } else {
        // Let syncRecruitCandidates grant the initial batch (isRefresh=false).
        s.buildingLastCreateTime = 0;
      }
    } else if (rawDeadline < 0 || legacySecondsStamp) {
      s.buildingLastCreateTime = 0;
    }
    changed = true;
  } else {
    if (s.discipleRefreshDay !== today) {
      s.discipleRefreshDay = today;
      s.discipleRefreshCount = 0;
      changed = true;
    }
    if (stele) {
      if (legacySecondsStamp) {
        s.discipleRefreshCount = 0;
        s.buildingLastCreateTime = s.buildingApprentices.length > 0
          ? ts + recruitRefreshCycleSec(0) * 1000
          : 0;
        changed = true;
      } else if (s.buildingApprentices.length > 0 && !(rawDeadline > ts)) {
        // Pool still has candidates: guarantee a future absolute ms deadline so
        // clients never see 0/past timestamps while waiting.
        s.buildingLastCreateTime = ts + recruitRefreshCycleSec(s.discipleRefreshCount) * 1000;
        changed = true;
      } else if (rawDeadline < 0) {
        s.buildingLastCreateTime = 0;
        changed = true;
      }
    } else if (rawDeadline < 0 || legacySecondsStamp) {
      s.buildingLastCreateTime = 0;
      changed = true;
    }
  }
  return changed;
}

// Called after any path removes candidates from the waiting pool. Whenever the
// pool becomes empty and the stele exists, a FULL fresh cooldown starting at
// `now` is written unconditionally (never leave a stale positive past stamp or
// 0 that makes the client immediately query and spawn a new batch).
function resetRecruitDeadlineOnPoolEmpty(s, now) {
  if (!s || !hasRecruitStele(s)) return false;
  if (!Array.isArray(s.buildingApprentices)) s.buildingApprentices = [];
  if (s.buildingApprentices.length > 0) return false;
  const ts = now || Date.now();
  const next = ts + recruitRefreshCycleSec(s.discipleRefreshCount) * 1000;
  if (Number(s.buildingLastCreateTime) !== next) {
    s.buildingLastCreateTime = next;
    return true;
  }
  return false;
}

function nextRecruitCandidateSeq(s, usedIds) {
  let seq = Number(s && s.counters && s.counters.candidateSeq) || 0;
  if (!Number.isFinite(seq) || seq < 50000) seq = 50000;
  if (usedIds) {
    usedIds.forEach(function (id) { if (Number.isFinite(id) && id > seq) seq = id; });
  }
  do { seq++; } while (usedIds && usedIds.has(seq));
  return seq;
}

// Pick one config and build a candidate respecting intra-batch uniqueness:
//   tier 0: configId, visible name and attr signature all unused
//   tier 1: configId and visible name unused
//   tier 2: configId unused
//   tier 3: fallback (only if pool too small)
function buildUniqueRecruitCandidate(s, cfgs, now, state) {
  if (!Array.isArray(cfgs) || !cfgs.length) return null;
  const ts = now || Date.now();
  const st = state && typeof state === "object" ? state : {};
  const usedIds = st.usedIds instanceof Set ? st.usedIds : new Set();
  const usedCfgIds = st.usedCfgIds instanceof Set ? st.usedCfgIds : new Set();
  const usedNames = st.usedNames instanceof Set ? st.usedNames : new Set();
  const usedSigs = st.usedSigs instanceof Set ? st.usedSigs : new Set();
  const avoidNameIds = st.avoidNameIds instanceof Set ? st.avoidNameIds : new Set();
  const avoidOutwards = st.avoidOutwards instanceof Set ? st.avoidOutwards : new Set();
  const rng = typeof st.rng === "function" ? st.rng : Math.random;
  let seq = Number(st.nextSeq) > 0 ? Math.floor(Number(st.nextSeq)) : nextRecruitCandidateSeq(s, usedIds);
  while (usedIds.has(seq)) seq++;
  const order = cfgs.slice();
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
  }
  let best = null;
  let bestTier = 99;
  for (let i = 0; i < order.length; i++) {
    const cfgId = Number(order[i]) || 0;
    const row = cfgId > 0 ? discipleConfigById(cfgId) : null;
    if (!row) continue;
    const trial = buildDiscipleFromConfig(s, cfgId, ts, {
      id: seq,
      avoidNameIds: avoidNameIds,
      avoidOutwards: avoidOutwards,
      rng: rng
    });
    if (!trial) continue;
    const nameKey = recruitCandidateNameKey(trial, row);
    const sigKey = recruitCandidateAttrSignature(trial);
    const cfgDup = usedCfgIds.has(cfgId);
    const nameDup = usedNames.has(nameKey);
    const sigDup = usedSigs.has(sigKey);
    let tier = 3;
    if (!cfgDup && !nameDup && !sigDup) tier = 0;
    else if (!cfgDup && !nameDup) tier = 1;
    else if (!cfgDup) tier = 2;
    if (tier < bestTier) {
      bestTier = tier;
      best = { cand: trial, cfgId: cfgId, nameKey: nameKey, sigKey: sigKey, tier: tier };
      if (tier === 0) break;
    }
  }
  if (!best) return null;
  const cand = best.cand;
  cand.id = seq;
  usedIds.add(seq);
  usedCfgIds.add(best.cfgId);
  usedNames.add(best.nameKey);
  usedSigs.add(best.sigKey);
  if (Number(cand.nameId) > 0) avoidNameIds.add(Number(cand.nameId));
  if (Number(cand.outward) > 0) avoidOutwards.add(Number(cand.outward));
  st.nextSeq = seq + 1;
  return best;
}

function addRecruitCandidates(s, count, now, opts) {
  if (!s) return [];
  if (!Array.isArray(s.buildingApprentices)) s.buildingApprentices = [];
  if (!s.counters || typeof s.counters !== "object") s.counters = {};
  const maxCount = recruitQueueVolume();
  const room = Math.max(0, maxCount - s.buildingApprentices.length);
  const want = Math.min(room, Math.max(0, Math.floor(Number(count) || 0)));
  if (want <= 0) return [];
  const cfgs = recruitCandidateConfigIds();
  if (!cfgs.length) return [];
  const usedIds = new Set();
  (s.apprentices || []).forEach(function (a) { usedIds.add(Number(a.id)); });
  s.buildingApprentices.forEach(function (a) { usedIds.add(Number(a.id)); });
  const usedCfgIds = new Set();
  const usedNames = new Set();
  const usedSigs = new Set();
  const avoidNameIds = new Set();
  const avoidOutwards = new Set();
  (s.apprentices || []).concat(s.buildingApprentices).forEach(function (a) {
    if (!a) return;
    if (Number(a.nameId) > 0) avoidNameIds.add(Number(a.nameId));
    if (Number(a.outward) > 0) avoidOutwards.add(Number(a.outward));
  });
  s.buildingApprentices.forEach(function (a) {
    if (!a) return;
    const row = discipleConfigById(a.configId);
    usedCfgIds.add(Number(a.configId) || 0);
    usedNames.add(recruitCandidateNameKey(a, row));
    usedSigs.add(recruitCandidateAttrSignature(a));
  });
  const state = {
    usedIds: usedIds,
    usedCfgIds: usedCfgIds,
    usedNames: usedNames,
    usedSigs: usedSigs,
    avoidNameIds: avoidNameIds,
    avoidOutwards: avoidOutwards,
    nextSeq: nextRecruitCandidateSeq(s, usedIds),
    rng: opts && typeof opts.rng === "function" ? opts.rng : Math.random
  };
  const added = [];
  const ts = now || Date.now();
  for (let i = 0; i < want; i++) {
    const picked = buildUniqueRecruitCandidate(s, cfgs, ts, state);
    if (!picked) break;
    const a = picked.cand;
    a.buildingId = 0;
    a.createTime = ts;
    s.buildingApprentices.push(a);
    added.push(a);
  }
  if (added.length) {
    s.counters.candidateSeq = Math.max(Number(s.counters.candidateSeq) || 0, state.nextSeq - 1);
  }
  return added;
}

// Repair already-persisted candidate pool corruption:
// 1) duplicate content (same configId, visible name or attribute signature,
//    e.g. 10008 + 10015 both 百灵) -> rebuild a distinct candidate;
// 2) duplicate / invalid candidate Id, or Id colliding with an owned disciple
//    (legacy saves had multiple candidates sharing id 2003, or colliding with
//    owned id) -> assign a NEW monotonic candidate ID while preserving its data.
// The client keys waiting candidates by Id (mBuildingDiscipleInfoMap /
// mBuildingWaitingArr) and tracks tested candidates by `$discipleId:<Id>$`.
function sanitizeRecruitPoolDuplicates(s) {
  if (!s || !Array.isArray(s.buildingApprentices) || !s.buildingApprentices.length) return false;
  const pool = s.buildingApprentices;
  const cfgs = recruitCandidateConfigIds();
  const ownedIds = new Set();
  (s.apprentices || []).forEach(function (a) { if (a) ownedIds.add(Number(a.id)); });
  const allReservedIds = new Set(ownedIds);
  pool.forEach(function (a) { if (a) allReservedIds.add(Number(a.id)); });
  const usedIds = new Set(ownedIds);
  const seenPoolIds = new Set();
  const avoidNameIds = new Set();
  const avoidOutwards = new Set();
  (s.apprentices || []).concat(pool).forEach(function (a) {
    if (!a) return;
    if (Number(a.nameId) > 0) avoidNameIds.add(Number(a.nameId));
    if (Number(a.outward) > 0) avoidOutwards.add(Number(a.outward));
  });
  const usedCfgIds = new Set();
  const usedNames = new Set();
  const usedSigs = new Set();
  const state = {
    usedIds: usedIds,
    usedCfgIds: usedCfgIds,
    usedNames: usedNames,
    usedSigs: usedSigs,
    avoidNameIds: avoidNameIds,
    avoidOutwards: avoidOutwards,
    nextSeq: nextRecruitCandidateSeq(s, allReservedIds),
    rng: Math.random
  };
  let changed = false;
  for (let i = 0; i < pool.length; i++) {
    const cand = pool[i];
    if (!cand) continue;
    const rawId = Number(cand.id);
    const validId = Number.isInteger(rawId) && rawId > 0;
    const idConflict = !validId || ownedIds.has(rawId) || seenPoolIds.has(rawId);
    const row = discipleConfigById(cand.configId);
    const cfgId = Number(cand.configId) || 0;
    const nameKey = recruitCandidateNameKey(cand, row);
    const sigKey = recruitCandidateAttrSignature(cand);
    const contentDup = usedCfgIds.has(cfgId) || usedNames.has(nameKey) || usedSigs.has(sigKey);
    if (contentDup) {
      if (!cfgs.length) continue;
      while (allReservedIds.has(state.nextSeq) || usedIds.has(state.nextSeq)) state.nextSeq++;
      const picked = buildUniqueRecruitCandidate(s, cfgs, cand.createTime || Date.now(), state);
      if (!picked) break;
      const fresh = picked.cand;
      fresh.buildingId = 0;
      fresh.createTime = cand.createTime || fresh.createTime;
      pool[i] = fresh;
      seenPoolIds.add(Number(fresh.id));
      allReservedIds.add(Number(fresh.id));
      usedIds.add(Number(fresh.id));
      changed = true;
      continue;
    }
    if (idConflict) {
      while (allReservedIds.has(state.nextSeq) || usedIds.has(state.nextSeq)) state.nextSeq++;
      const newId = state.nextSeq;
      state.nextSeq = newId + 1;
      cand.id = newId;
      if (row) cand.name = discipleLocalizedName(row.name, "弟子·" + newId);
      seenPoolIds.add(newId);
      allReservedIds.add(newId);
      usedIds.add(newId);
      changed = true;
    } else {
      seenPoolIds.add(rawId);
      usedIds.add(rawId);
    }
    usedCfgIds.add(cfgId);
    usedNames.add(nameKey);
    usedSigs.add(sigKey);
  }
  if (changed && s.counters && typeof s.counters === "object") {
    s.counters.candidateSeq = Math.max(Number(s.counters.candidateSeq) || 0, Number(state.nextSeq) - 1);
  }
  return changed;
}

// Generates candidates only when the stele exists, the waiting pool is empty
// and the next-arrival deadline has elapsed (or was never scheduled). Used by
// login, 8001 completion and CSQueryBuildingApprenticeReq. Never tops up a
// partially filled pool and never refills inside recruit/dismiss handlers.
function syncRecruitCandidates(s, now) {
  if (!s || typeof s !== "object") return { added: [], changed: false, legacy: false };
  const ts = now || Date.now();
  const rawDeadlineBefore = Number(s.buildingLastCreateTime);
  const legacy = !(typeof s.discipleRefreshDay === "string" && s.discipleRefreshDay) ||
    (rawDeadlineBefore > 0 && rawDeadlineBefore < 1e11);
  const normalized = normalizeRecruitSchedule(s, ts);
  const result = { added: [], changed: normalized, legacy: legacy };
  if (!hasRecruitStele(s)) return result;
  if (s.buildingApprentices.length > 0) return result;
  const deadline = Number(s.buildingLastCreateTime) || 0;
  let isRefresh = false;
  if (deadline <= 0) {
    isRefresh = false; // first batch for a newly built stele
  } else if (ts >= deadline) {
    isRefresh = !legacy; // legacy empty pool with stale stamp gets a fresh initial batch
  } else {
    return result; // cooldown still running
  }
  const nextCount = isRefresh ? (Number(s.discipleRefreshCount) || 0) + 1 : 0;
  const batch = addRecruitCandidates(s, recruitQueueVolume(), ts);
  if (!batch.length) return result;
  if (isRefresh) s.discipleRefreshCount = nextCount;
  s.buildingLastCreateTime = ts + recruitRefreshCycleSec(nextCount) * 1000;
  result.added = batch;
  result.changed = true;
  return result;
}

function apprenticeObjCandidates(s) {
  return (s.buildingApprentices || []).map(apprenticeObj);
}

// Map each assigned apprentice to their building + slot index so
// SCApprenticeInfo reports WorkingBuildingID/WorkingPosIndex up front. The
// client's DiscipleDailyData.PrepareLobbyEntry runs before it derives these
// from BuildingInfo (and from SCApprenticeInfo.WorkingBuildingID), so leaving
// them 0 marks every working disciple "not in place" and hides production
// bubbles/heads until a later manual refresh.
function apprenticeWorkingMap(s) {
  const map = new Map();
  const buildings = s && s.buildings && typeof s.buildings === "object" ? s.buildings : {};
  Object.keys(buildings).forEach(function (k) {
    const b = buildings[k];
    if (!b || !Array.isArray(b.apprentices)) return;
    const bid = Number(b.id) || 0;
    b.apprentices.forEach(function (raw, idx) {
      const id = Number(raw) || 0;
      if (id > 0 && !map.has(id)) map.set(id, { buildingId: bid, posIndex: idx });
    });
  });
  return map;
}

function apprenticeInfoObj(s) {
  const list = s.apprentices || [];
  // Apprentices = owned disciples; WorkingBuildingID/WorkingPosIndex come from
  // the buildings they are assigned to. BuildingApprentices are candidates
  // waiting at the spirit-root stele to be recruited/rejected.
  const workMap = apprenticeWorkingMap(s);
  return {
    Apprentices: list.map(function (a) {
      return apprenticeObj(a, workMap.get(Number(a.id)));
    }),
    BuildingLastCreateTime: recruitDeadlineForOutput(s),
    BuildingApprentices: apprenticeObjCandidates(s),
    CheckedApprenticeIds: [],
    RumoApprentices: []
  };
}

function petListObj(s) {
  return (s.pets || []).map(function (p) {
    return {
      PetId: p.petId,
      CapturedAt: p.capturedAt || 0,
      Contracted: !!p.contracted,
      Favorability: p.favorability || 0,
      ContractCount: p.contractCount || 0,
      Level: p.level || 1,
      Realm: p.realm || 1,
      RefineAttrs: p.refine || {},
      PendingRefineAttrs: p.pendingRefine || {},
      SkillCooldownEndAt: Number(p.skillCooldownEndAt) || 0,
      SkillBuffEndAt: Number(p.skillBuffEndAt) || 0,
      Power: p.power || 0
    };
  });
}

function guildBasicObjForGuild(s, g) {
  if (!g) return null;
  const members = Array.isArray(g.members) ? g.members : [];
  const pres = guildPresidentMember(g);
  const isSelfPresident = pres && Number(pres.roleId) === Number(s.player.roleId);
  return {
    GuildID: g.id,
    ServerID: s.player.serverId,
    GuildName: g.name,
    GuildFlag: g.flag || 1,
    CombatScore: isSelfPresident ? playerCombatScore(s) : (Number(pres && pres.battleScore) || 0),
    InnerNotice: g.innerNotice || g.notice || "",
    OuterNotice: g.notice || "",
    IsDisbanded: false,
    NeedApprove: !!g.needApprove,
    CreateTimestamp: g.createTime || 0,
    HistoryBattleScore: 0,
    MemberCount: members.length,
    PresidentRoleId: pres ? Number(pres.roleId) : 0,
    PresidentName: pres ? (pres.name || "道友") : "",
    Exp: Number(g.exp) || 0,
    SevenDayActiveValue: 0,
    Level: Number(g.level) || 1,
    OrgServerId: s.player.serverId,
    GuildFlagColor: g.flagColor || 0,
    GuildSimpleName: g.simpleName || "",
    GuildSect: Number(g.sect) || 0,
    GuildBannerColor: Number(g.bannerColor) || 0,
    SpiritPoolExp: Number(g.spiritPoolExp) || 0,
    RepairExp: Number(g.repairExp) || 0,
    JoinBattleScoreRequirement: Number(g.joinBattleScoreRequirement) || 0,
    RefuseApplyWhenFull: false,
    WeChatInfo: g.wechatInfo || ""
  };
}

function guildBasicObj(s) {
  const g = guildState(s);
  return guildBasicObjForGuild(s, g);
}

function guildMemberObj(s) {
  const g = guildState(s);
  const member = (g && g.members || []).find(function (m) { return Number(m.roleId) === Number(s.player.roleId); }) || {};
  return {
    RoleId: s.player.roleId,
    // Internal position 1 = president; client EGuildPosition.President is 10.
    Position: Number(member.position) === 1 ? 10 : (Number(member.position) || 10),
    JoinTimestamp: Number(member.joinTimestamp) || (g && g.joinTime) || Date.now(),
    BattleScore: playerCombatScore(s),
    LastUpdateTime: Date.now(),
    Name: s.player.name,
    Icon: "",
    WeekDonate: Number(member.weekDonate) || 0,
    ProfessionId: s.player.professionId,
    IsOnline: true,
    Realm: 1,
    ServerId: s.player.serverId,
    Sex: s.player.sex,
    JulingzhenLevel: (s.radar && s.radar.level) || 1
  };
}

function selfGuildInfoObj(s) {
  const g = syncPlayerGuild(s);
  const gs = g ? guildState(s) : null;
  const t = gs ? guildMaterialTimes(s) : { free: 0, recoverMs: 0, pay: 0 };
  const applyInfos = [];
  if (!gs && s.guildApply && Number(s.guildApply.guildId) > 0) {
    const gA = guildById(s.guildApply.guildId);
    if (gA) {
      applyInfos.push({
        GuildId: Number(gA.id),
        ApplyTimestamp: Number(s.guildApply.applyTimestamp) || Date.now(),
        GuildName: gA.name || "",
        GuildFlag: gA.flag || 1,
        Level: Number(gA.level) || 1,
        MemberCount: (gA.members || []).length,
        SevenDayActiveValue: 0,
        GuildFlagColor: Number(gA.flagColor) || 0,
        GuildSimpleName: gA.simpleName || "",
        GuildSect: Number(gA.sect) || 0,
        GuildBannerColor: Number(gA.bannerColor) || 0,
        CombatScore: 0
      });
    }
  }
  return {
    Result: 0,
    GuildId: gs ? gs.id : 0,
    HasJoinedGuild: !!gs,
    JoinGuildTsMillis: gs ? (function () {
      const me = (gs.members || []).find(function (m) { return Number(m.roleId) === Number(s.player.roleId); });
      return Number(me && me.joinTimestamp) || gs.joinTime || 0;
    })() : 0,
    ApplyInfos: applyInfos,
    InvitedInfos: [],
    PendingInfos: [],
    LastLeaveGuildId: Number(s.lastLeaveGuildId) || 0,
    LastLeaveGuildTimestamp: Number(s.lastLeaveGuildTime) || 0,
    DailyShareTimes: 0,
    DailyInviteTimes: 0,
    DailyDonateTimes: 0,
    DailyKickTimes: 0,
    DailyBargainTimes: 0,
    DailyBargainBuyTimes: 0,
    DailyChestGetTimes: 0,
    GuildMaterialFreeDonateTime: t.free,
    GuildMaterialFreeDonateRecoverTsMillis: t.recoverMs,
    GuildMaterialDailyPayDonateTime: t.pay,
    GuildTechFreeDonateTime: gs ? guildTechDonateTimes(gs).GuildTechFreeDonateTime : 0,
    GuildTechFreeDonateRecoverTsMillis: gs ? guildTechDonateTimes(gs).GuildTechFreeDonateRecoverTsMillis : 0,
    GuildTechDailyPayDonateTime: gs ? (Number(gs.tech.payUsed) || 0) : 0,
    // Without CustomAuthInfo the client leaves mSelfPermissions empty even
    // for the president. Position 10 uses the official permission table.
    CustomAuthInfo: { IsCustomEdit: false, EnableAuthIds: [] },
    SlgFightMonsterLevel: 0,
    S2ExtraNpcFightMonsterLevel: 0,
    HasUsedS0FreeAscension: !!(s.cross && s.cross.s0 && (s.cross.s0.freeAscensionUsed || s.cross.s0.ascended))
  };
}

function guildPreviewObj(s) {
  syncPlayerGuild(s);
  if (s.guild) return guildBasicObj(s);
  const first = allGuilds()[0] || null;
  if (first) return guildBasicObjForGuild(s, first);
  return {
    GuildID: 0,
    ServerID: s.player.serverId,
    GuildName: "",
    GuildSimpleName: "",
    GuildFlag: 1,
    GuildFlagColor: 0,
    GuildSect: 0,
    GuildBannerColor: 0,
    CombatScore: 0,
    InnerNotice: "",
    OuterNotice: "",
    IsDisbanded: false,
    NeedApprove: false,
    CreateTimestamp: 0,
    HistoryBattleScore: 0,
    MemberCount: 0,
    PresidentRoleId: 0,
    PresidentName: "",
    Exp: 0,
    SevenDayActiveValue: 0,
    Level: 1,
    OrgServerId: s.player.serverId,
    JoinBattleScoreRequirement: 0,
    RefuseApplyWhenFull: false,
    WeChatInfo: "",
    SpiritPoolExp: 0,
    RepairExp: 0
  };
}

function guildStarObj(s) {
  const g = guildState(s);
  if (!g) return { TotalStars: 0, BfData: [], CrossThronData: [] };
  return {
    TotalStars: Number(g.totalStars) || 0,
    BfData: [],
    CrossThronData: []
  };
}

function ensureGuild(s, name) {
  if (s.guild) return s.guild;
  const reg = loadGuildRegistry();
  let id = Math.max(1, Number(reg.nextId) || 1);
  while (reg.has(id)) id++;
  reg.nextId = id + 1;
  const gname = String(name || "单机仙盟").slice(0, 6);
  const g = {
    id: id,
    name: gname,
    simpleName: gname.slice(0, 2),
    flag: 1,
    flagColor: 0,
    notice: "欢迎道友加入本盟。",
    innerNotice: "",
    needApprove: false,
    createTime: Date.now(),
    joinTime: Date.now(),
    level: 1,
    exp: 0,
    presidentRoleId: Number(s.player.roleId),
    members: [{ roleId: s.player.roleId, position: 1, joinTimestamp: Date.now(), name: s.player.name, professionId: s.player.professionId, sex: s.player.sex, battleScore: playerCombatScore(s) }],
    applies: [],
    appliesSeeded: false
  };
  reg.set(id, g);
  s.guild = g;
  guildState(s);
  persistGuildRegistry();
  store.save();
  return s.guild;
}

// ---- mine (矿洞) ----
// Server-authoritative mine grid. The lobby bubble polls CSMineOpenReq until it
// learns a real TieGaoMax, and the panel can only be played if the grid, the
// tools and the recovery clock are all real, persisted state.
const MINE_FALLBACK = { tieGao: 90001, dianZuan: 90002, zhaDan: 90003, xMax: 6, tieGaoMaxBase: 60, recoverSec: 900 };

function mineConf() {
  const c = config.mineConstant() || {};
  return {
    tieGao: Number(c.MineTieGaoId) || MINE_FALLBACK.tieGao,
    dianZuan: Number(c.MineDianZuanId) || MINE_FALLBACK.dianZuan,
    zhaDan: Number(c.MineZhaDanId) || MINE_FALLBACK.zhaDan,
    xMax: Number(c.MineXMax) || MINE_FALLBACK.xMax,
    tieGaoMaxBase: Number(c.MineTieGaoMaxBase) || MINE_FALLBACK.tieGaoMaxBase,
    recoverSec: Number(c.MineTieGaoRecoverSec) || MINE_FALLBACK.recoverSec,
    freeDayLimit: {
      tieGao: Number(c.MineTieGaoFreeDayLimit) || 0,
      dianZuan: Number(c.MineDianZuanFreeDayLimit) || 0,
      zhaDan: Number(c.MineZhaDanFreeDayLimit) || 0
    }
  };
}

function mineBlockKey(x, y) {
  return x + "_" + y;
}

// Deterministic per-cell noise so the grid never changes between restarts.
function mineNoise(seed, x, y, salt) {
  let h = (seed ^ Math.imul(x + 7919, 374761393) ^ Math.imul(y + 104729, 668265263) ^ Math.imul(salt, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

function ensureMine(s) {
  if (!s.mine) s.mine = { blocks: {}, molds: [], depth: 0, depthEnd: 120, tieGaoMax: 60, tieGaoAt: Date.now(), freeDay: "", freeLeft: {}, seed: Date.now() % 2147483647 };
  const mine = s.mine;
  if (!mine.blocks || typeof mine.blocks !== "object") mine.blocks = {};
  if (!Array.isArray(mine.molds)) mine.molds = [];
  const conf = mineConf();
  if (!Number.isFinite(mine.depthEnd) || mine.depthEnd < 20) mine.depthEnd = 120;
  if (!Number.isFinite(mine.seed)) mine.seed = Date.now() % 2147483647;
  if (!mine.tieGaoMax || mine.tieGaoMax <= 0) mine.tieGaoMax = conf.tieGaoMaxBase;
  const ores = config.mineOres();
  for (let y = 0; y < mine.depthEnd; y++) {
    for (let x = 0; x < conf.xMax; x++) {
      const key = mineBlockKey(x, y);
      if (mine.blocks[key]) continue;
      const r1 = mineNoise(mine.seed, x, y, 1);
      let slotType = 1;
      let hp = 0;
      if (r1 < 0.70) { slotType = 1; hp = 0; }
      else if (r1 < 0.88) { slotType = 2; hp = 2; }
      else { slotType = 3; hp = 1; }
      let oreType = 0;
      let boxId = 0;
      const r2 = mineNoise(mine.seed, x, y, 2);
      if (r2 < 0.18 && ores.length) {
        const pick = ores[Math.min(ores.length - 1, Math.floor(mineNoise(mine.seed, x, y, 3) * ores.length))];
        if (pick) { oreType = Number(pick.ID) || 0; boxId = Number(pick.boxID) || 0; }
      }
      mine.blocks[key] = { x: x, y: y, slotType: slotType, hp: hp, oreType: oreType, boxId: boxId, bright: 1 };
    }
  }
  // One treasure room every 20 rows, anchored to the row so positions are stable.
  if (!mine.molds.length) {
    const molds = config.mineMolds();
    if (molds.length) {
      for (let y = 3; y < mine.depthEnd; y += 20) {
        // Integer row index: (y/20) is fractional for y=3,23,... and would
        // index the config array out of bounds (undefined).
        const m = molds[Math.floor(y / 20) % molds.length];
        if (m) mine.molds.push({ MoldId: Number(m.ID), X: 0, Y: y });
      }
    }
  }
  // current depth = first row that is not fully dug out
  let depth = 0;
  while (depth < mine.depthEnd) {
    let done = true;
    for (let x = 0; x < conf.xMax; x++) {
      const c = mine.blocks[mineBlockKey(x, depth)];
      if (c && Number(c.hp) > 0) { done = false; break; }
    }
    if (!done) break;
    depth++;
  }
  mine.depth = depth;
  return mine;
}

// 铁镐 regenerates one point every MineTieGaoRecoverSec up to MineTieGaoMaxBase.
function applyMineRecovery(s, now) {
  const mine = ensureMine(s);
  const conf = mineConf();
  const interval = Math.max(1, conf.recoverSec) * 1000;
  const last = Number(mine.tieGaoAt) || now;
  const have = Number(s.items[String(conf.tieGao)]) || 0;
  if (have >= (mine.tieGaoMax || conf.tieGaoMaxBase)) { mine.tieGaoAt = now; return false; }
  const gained = Math.floor((now - last) / interval);
  if (gained <= 0) return false;
  addItem(s, conf.tieGao, Math.min(gained, (mine.tieGaoMax || conf.tieGaoMaxBase) - have));
  mine.tieGaoAt = last + gained * interval;
  if ((Number(s.items[String(conf.tieGao)]) || 0) >= (mine.tieGaoMax || conf.tieGaoMaxBase)) mine.tieGaoAt = now;
  return true;
}

function mineCdInfo(s, now) {
  const mine = ensureMine(s);
  const conf = mineConf();
  const interval = Math.max(1, conf.recoverSec);
  const last = Number(mine.tieGaoAt) || now;
  const elapsed = Math.floor((now - last) / 1000);
  const left = ((interval - (elapsed % interval)) % interval) || interval;
  return { cdLeft: left, cd: interval, tieGaoMax: mine.tieGaoMax || conf.tieGaoMaxBase };
}

// Wire coordinates are 1-based (client: col 1..MineXMax, row 1..depthEnd);
// internal blocks stay 0-based so older saves remain valid.
function mineRewardFor(cell) {
  if (!cell || !cell.oreType) return [];
  const ore = config.mineOre(cell.oreType);
  if (!ore) return [];
  return config.rewardItems(ore.reward_id).map(function (it) {
    return { X: Number(cell.x) + 1, Y: Number(cell.y) + 1, ItemId: it.ItemId, Count: it.ItemNum };
  });
}

function mineCellObj(cell) {
  return {
    X: Number(cell.x) + 1, Y: Number(cell.y) + 1,
    SlotType: Number(cell.slotType) || 1,
    HP: Math.max(0, Number(cell.hp) || 0),
    OreType: Number(cell.oreType) || 0,
    BoxId: Number(cell.boxId) || 0,
    Bright: Number(cell.bright) || 0
  };
}

// Client MineConst.BOMB_OFFSETS (13-cell diamond around the anchor).
const MINE_BOMB_OFFSETS = [
  [0, -2], [-1, -1], [0, -1], [1, -1], [-2, 0], [-1, 0],
  [0, 0], [1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [0, 2]
];
const MINE_VISIBLE_ROWS = 7;
const MINE_TOP_BUFFER_ROWS = 1;

function mineCells(s) {
  const out = [];
  const mine = ensureMine(s);
  Object.keys(mine.blocks).forEach(function (k) {
    const c = mine.blocks[k];
    if (c) out.push(mineCellObj(c));
  });
  return out;
}

function mineDigRewards(s, cell, rewards) {
  // Digging through a block exposes (and awards) the ore it holds.
  if (!cell.oreType) return;
  mineRewardFor(cell).forEach(function (r) {
    addItem(s, r.ItemId, r.Count);
    rewards.push(r);
  });
  cell.oreType = 0;
  cell.boxId = 0;
  cell.bright = 1;
}

function todayKey(now) {
  return new Date(now || Date.now()).toISOString().slice(0, 10);
}

// ---- SLG arena (斗法台 / GVGDouFa) ----
// The official panel reads SCGVGDouFaListResp exclusively, and every time value
// in GVGDouFaBaseStruct is MILLISECONDS: the client computes
//   startTimeSec = PkBeginSeconds / 1000, endTimeSec = ShowBeginSeconds / 1000,
//   closeTimeSec = EndSeconds / 1000, preview = [PrepareSeconds, PkBeginSeconds)
// and drops the arena (panel closes instantly) unless
//   now_ms >= PrepareSeconds && now_ms < EndSeconds.
const ARENA_BATTLE_MS = 6 * 3600 * 1000;
const ARENA_CLOSE_MS = 3600 * 1000;
// 客户端可能先 Query:true（开战）再补 Done:true（结算）；同一目标 60s 内只结算一次。
// Scoped per save state (WeakMap keyed by the per-save state object) so it never
// leaks cached responses between accounts/roles.
const ARENA_RECENT_SETTLE_MS = 60000;
const arenaRecentSettleBySave = new WeakMap();

function arenaWindow(s, now) {
  const a = s.arena || (s.arena = {});
  if (!a.window || typeof a.window !== "object") a.window = {};
  const w = a.window;
  if (!w.cfgId) w.cfgId = 1001;
  // 窗口自维持：一旦进入结算/关闭段（now >= showBeginMs）就立刻开新一轮，
  // 保证单机服任何时候打开斗法台都是可挑战的 PK 阶段（否则结算后的 1 小时里
  // 面板只有“去提升”）。
  if (!(w.endMs > now) || !(w.pkBeginMs > 0) || now >= Number(w.showBeginMs || 0)) {
    w.prepareMs = now - 2 * 3600 * 1000;
    w.pkBeginMs = now - 3600 * 1000;
    w.showBeginMs = now + ARENA_BATTLE_MS;
    w.endMs = w.showBeginMs + ARENA_CLOSE_MS;
    store.save();
  }
  let pw = w.preview;
  // 客户端 GetArenaStatus() 会先看 preview 表：只要 preview 里出现同一个 CfgId，
  // 该赛区就会一直显示为 Preview（只有“去提升”、没有“挑战”）。
  // 单机沙盒不提供预告赛区，preview 一律作废，保证 1001 始终是可挑战的 Battle 阶段。
  if (!pw || typeof pw !== "object" || !(pw.endMs <= now)) {
    pw = w.preview = {
      cfgId: 0,
      prepareMs: 0,
      pkBeginMs: 0,
      showBeginMs: 0,
      endMs: 0
    };
    store.save();
  }
  return { battle: w, preview: pw };
}

function arenaCfgState(s, cfgId) {
  const a = s.arena || (s.arena = {});
  if (!a.cfgs || typeof a.cfgs !== "object") a.cfgs = {};
  const key = String(cfgId);
  const cfg = config.doufaArena(cfgId) || {};
  let c = a.cfgs[key];
  if (!c || typeof c !== "object") {
    // 斗法台 uses its own configured initial_point, not the basic arena score.
    let initScore = 1000;
    if (Array.isArray(cfg.initial_point) && cfg.initial_point.length) {
      const p = cfg.initial_point[0];
      initScore = Array.isArray(p) ? (Number(p[1]) || 1000) : (Number(p) || 1000);
    }
    c = a.cfgs[key] = {
      todayBattleCnt: 0,
      matchRefreshCnt: 0,
      battleCntBuffer: 0,
      rewardTodayBattleCnt: 0,
      rewardAchievementId: 0,
      lickCnt: 0,
      maxRank: Number(cfg.rank_num) || 1000,
      score: initScore,
      rank: 1,
      day: todayKey(Date.now())
    };
  }
  if (!c.attackBattle || typeof c.attackBattle !== "object") c.attackBattle = { FairyInfo: {}, SutraInfo: {}, BuildId: DEFAULT_FORMATION };
  if (!c.defendBattle || typeof c.defendBattle !== "object") c.defendBattle = { FairyInfo: {}, SutraInfo: {}, BuildId: DEFAULT_FORMATION };
  const today = todayKey(Date.now());
  if (c.day !== today) {
    c.todayBattleCnt = 0;
    c.matchRefreshCnt = 0;
    c.battleCntBuffer = 0;
    c.rewardTodayBattleCnt = 0;
    c.day = today;
  }
  if (!(c.maxRank > 0)) c.maxRank = Number(cfg.rank_num) || 1000;
  return c;
}

function arenaRoleSimple(s, extra) {
  const p = s.player;
  return Object.assign({
    RoleId: p.roleId,
    Name: p.name,
    Icon: "",
    CombatScore: playerCombatScore(s),
    ProfessionId: p.professionId || 1,
    GuildId: s.guild ? s.guild.id : 0,
    GuildName: s.guild ? s.guild.name : "",
    GuildSimpleName: s.guild ? (s.guild.simpleName || s.guild.name) : "",
    GuildPos: s.guild ? 1 : 0,
    Realm: 1,
    SkinList: [],
    Sex: (Number(p.sex) === 1 || Number(p.sex) === 2) ? Number(p.sex) : 1,
    JuLingZhenLevel: (s.radar && s.radar.level) || 1,
    ServerId: p.serverId,
    LikeCount: 0,
    Age: 18,
    LastLoginTimeSec: Math.floor((s.lastLogin || Date.now()) / 1000),
    OrgServerId: p.serverId,
    HistoryMaxSlgArmyCombat: playerCombatScore(s)
  }, extra || {});
}

function arenaInfoObj(s, cfgId) {
  const c = arenaCfgState(s, cfgId);
  return {
    AttackBattle: Object.assign({ FairyInfo: {}, SutraInfo: {}, BuildId: DEFAULT_FORMATION }, c.attackBattle || {}),
    DefendBattle: Object.assign({ FairyInfo: {}, SutraInfo: {}, BuildId: DEFAULT_FORMATION }, c.defendBattle || {}),
    AchievementId: 0,
    RewardAchievementId: c.rewardAchievementId || 0,
    LickCnt: c.lickCnt || 0,
    LastLickMs: 0,
    BeLickCnt: 0,
    TodayBattleCnt: c.todayBattleCnt || 0,
    LastBattleMs: 0,
    RewardTodayBattleCnt: c.rewardTodayBattleCnt || 0,
    LastRefeshDefendListMs: Number(c.lastRefeshMs) || 0,
    MatchRefreshCnt: c.matchRefreshCnt || 0,
    MaxRank: c.maxRank || 1000,
    BattleCntBuffer: c.battleCntBuffer || 0
  };
}

function arenaSelfRankObj(s, cfgId) {
  const c = arenaCfgState(s, cfgId);
  return {
    RoleSimple: arenaRoleSimple(s),
    Score: Number(c.score) || 1000,
    Rank: Number(c.rank) || 1,
    LickCnt: Number(c.lickCnt) || 0,
    MaxSoliderIdLevel: 1,
    ServerId: s.player.serverId
  };
}

function arenaBaseObj(cfgId, w) {
  return {
    CfgId: Number(cfgId),
    PrepareSeconds: Math.floor(w.prepareMs),
    PkBeginSeconds: Math.floor(w.pkBeginMs),
    ShowBeginSeconds: Math.floor(w.showBeginMs),
    EndSeconds: Math.floor(w.endMs)
  };
}

function arenaRankBots(s, cfgId, count) {
  const self = arenaCfgState(s, cfgId);
  const base = Number(self.score) || 1000;
  const combat = playerCombatScore(s);
  const names = ["云中客", "青莲剑客", "无名散修", "沧海月明", "剑归南山"];
  const out = [];
  for (let i = 0; i < count; i++) {
    const name = names[i % names.length] + (i >= names.length ? "·" + (i + 1) : "");
    out.push({
      RoleSimple: {
        RoleId: 900001 + i,
        Name: name,
        Icon: "",
        CombatScore: Math.max(500, Math.round(combat * (0.95 - i * 0.03))),
        ProfessionId: 1 + (i % 3),
        GuildId: 0,
        GuildName: "",
        GuildSimpleName: "",
        GuildPos: 0,
        Realm: 1 + (i % 5),
        SkinList: [],
        Sex: 1,
        JuLingZhenLevel: 1,
        ServerId: s.player.serverId,
        LikeCount: 0,
        Age: 18,
        LastLoginTimeSec: 0,
        OrgServerId: s.player.serverId
      },
      Score: Math.max(1, base - 20 * (i + 1)),
      Rank: (Number(self.rank) || 1) + i + 1,
      LickCnt: 0,
      MaxSoliderIdLevel: 1,
      ServerId: s.player.serverId
    });
  }
  return out;
}

// ---- guild persisted sub-state ----
// Guilds are shared between accounts through one in-memory registry persisted
// to data/guilds.json. Each player's save holds a reference to the same guild
// object, so applications, members, ranks and logs are visible across accounts.
const GUILDS_PATH = paths.GUILDS_PATH;
let guildRegistry = null;
let lastGuildRegistryJson = "";

function loadGuildRegistry() {
  if (guildRegistry) return guildRegistry;
  guildRegistry = new Map();
  let maxId = 0;
  try {
    if (fs.existsSync(GUILDS_PATH)) {
      const raw = JSON.parse(fs.readFileSync(GUILDS_PATH, "utf8"));
      if (raw && typeof raw === "object" && raw.guilds && typeof raw.guilds === "object") {
        Object.keys(raw.guilds).forEach(function (k) {
          const g = raw.guilds[k];
          if (g && typeof g === "object") {
            const gid = Number(g.id) || Number(k) || 0;
            if (gid > 0) {
              g.id = gid;
              guildRegistry.set(gid, g);
              if (gid > maxId) maxId = gid;
            }
          }
        });
        if (Number(raw.nextId) > maxId) maxId = Number(raw.nextId) - 1;
      }
    }
  } catch (e) { /* start with no guilds */ }
  guildRegistry.nextId = maxId + 1;
  return guildRegistry;
}

function persistGuildRegistry() {
  if (!guildRegistry) return;
  const obj = { nextId: Number(guildRegistry.nextId) || 1, guilds: {} };
  guildRegistry.forEach(function (g, id) { obj.guilds[String(id)] = g; });
  const json = JSON.stringify(obj);
  if (json === lastGuildRegistryJson) return;
  lastGuildRegistryJson = json;
  try {
    fs.mkdirSync(path.dirname(GUILDS_PATH), { recursive: true });
    const tmp = GUILDS_PATH + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
    fs.renameSync(tmp, GUILDS_PATH);
  } catch (e) { /* best effort */ }
}

function guildById(gid) {
  const reg = loadGuildRegistry();
  return reg.get(Number(gid)) || null;
}

function allGuilds() {
  const reg = loadGuildRegistry();
  const out = [];
  reg.forEach(function (g) { out.push(g); });
  out.sort(function (a, b) { return Number(a.id) - Number(b.id); });
  return out;
}

function guildPresidentMember(g) {
  if (!g) return null;
  const members = Array.isArray(g.members) ? g.members : [];
  if (!members.length) return null;
  return members.find(function (m) { return Number(m.roleId) === Number(g.presidentRoleId); }) ||
    members.find(function (m) { return Number(m.position) === 1; }) ||
    members[0];
}

// Bind a loaded save to the authoritative shared guild object. Also resolves a
// pending application or an acceptance that happened while this account was
// offline.
function syncPlayerGuild(s) {
  if (!s || !s.player) return null;
  const reg = loadGuildRegistry();
  if (s.guild && typeof s.guild === "object") {
    const gid = Number(s.guild.id) || 0;
    if (gid > 0) {
      const existing = reg.get(gid);
      if (existing) {
        s.guild = existing;
      } else {
        reg.set(gid, s.guild);
        if (gid >= Number(reg.nextId || 1)) reg.nextId = gid + 1;
      }
      if (Number(reg.nextId || 1) <= gid) reg.nextId = gid + 1;
    }
  }
  if (!s.guild && s.guildApply && Number(s.guildApply.guildId) > 0) {
    const g = reg.get(Number(s.guildApply.guildId));
    const roleId = Number(s.player.roleId);
    if (!g) {
      s.guildApply = null;
    } else {
      const isMember = (g.members || []).some(function (m) { return Number(m.roleId) === roleId; });
      if (isMember) {
        s.guild = g;
        s.guildApply = null;
      } else {
        const stillPending = (g.applies || []).some(function (a) { return Number(a.roleId) === roleId; });
        if (!stillPending) s.guildApply = null;
      }
    }
  }
  if (!s.guild) {
    // Fallback: a real member record may exist in the registry even if the
    // local save lost its guild binding.
    const roleId = Number(s.player.roleId);
    const found = allGuilds().find(function (g) {
      return (g.members || []).some(function (m) { return Number(m.roleId) === roleId; });
    });
    if (found) s.guild = found;
  }
  return s.guild || null;
}

function findSaveKeyByRoleId(roleId) {
  const rid = Number(roleId) || 0;
  if (rid <= 0) return null;
  const keys = store.listSaveKeys();
  for (let i = 0; i < keys.length; i++) {
    const st = store.peekSave(keys[i]);
    if (st && st.player && Number(st.player.roleId) === rid) return keys[i];
  }
  return null;
}

function applyToOtherPlayer(roleId, mutator) {
  const key = findSaveKeyByRoleId(roleId);
  if (!key) return false;
  return store.runWithSave(key, function () {
    const st = store.get();
    if (!st) return false;
    mutator(st);
    store.save();
    return true;
  });
}

function guildState(s) {
  const g = s.guild;
  if (!g) return null;
  if (!g.simpleName) g.simpleName = String(g.name || "").slice(0, 2);
  if (!g.hall || typeof g.hall !== "object") {
    g.hall = { level: 1, material: 0, moveTimes: 0, moveRefreshMs: 0, posX: 0, posY: 0, status: 3 };
  }
  if (Number(g.hall.status) === 0) g.hall.status = 3;
  if (!g.tech || typeof g.tech !== "object") {
    g.tech = { nodes: {}, freeDonateAt: 0, freeUsed: 0, payUsed: 0, day: "" };
  }
  if (!g.tech.nodes || typeof g.tech.nodes !== "object") g.tech.nodes = {};
  if (!Array.isArray(g.logs)) g.logs = [];
  if (!Array.isArray(g.members) || !g.members.length) {
    g.members = [{ roleId: s.player.roleId, position: 1, joinTimestamp: g.joinTime || Date.now(), name: s.player.name }];
  }
  if (!Number(g.presidentRoleId) || !g.members.some(function (m) { return Number(m.roleId) === Number(g.presidentRoleId); })) {
    const pres = g.members.find(function (m) { return Number(m.position) === 1; }) || g.members[0];
    g.presidentRoleId = Number(pres.roleId) || 0;
  }
  const tier = config.guildLevelByExp(Number(g.exp) || 0);
  g.level = Math.max(tier + 1, Number(g.hall.level) || 1);
  return g;
}

function guildTierRow(g) {
  // guild_tbguild.id starts at 0 while the displayed level starts at 1.
  return config.guildLevelRow(Math.max(0, (Number(g.level) || 1) - 1));
}

function guildMaterialMax(g) {
  const row = guildTierRow(g);
  return Number(row.guild_resource_limit) || 50000;
}

function guildHallObj(s) {
  const g = guildState(s);
  if (!g) return {};
  return {
    Level: Number(g.hall.level) || 1,
    MaterialCurCnt: Math.max(0, Number(g.hall.material) || 0),
    MaterialMaxCnt: guildMaterialMax(g),
    CurMoveTimes: Number(g.hall.moveTimes) || 0,
    MaxMoveTimes: 1,
    MoveRefreshTimeMs: Number(g.hall.moveRefreshMs) || 0,
    RechooseBuildPosTimes: 1,
    GuildHallFirstBuildDDL1Ms: 0,
    GuildHallFirstBuildDDL2Ms: 0,
    HallStatus: Number(g.hall.status) || 3,
    GuildHallPosX: Number(g.hall.posX) || 0,
    GuildHallPosY: Number(g.hall.posY) || 0
  };
}

// Guild donation limits come from guildconstant_tbguildconstant.
function guildConstant(key, fallback) {
  const rows = config.table("guildconstant_tbguildconstant") || [];
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row || row[key] === undefined || row[key] === null) return fallback;
  return row[key];
}

function guildMaterialTimes(s) {
  const g = guildState(s);
  if (!g) return { free: 0, recoverMs: 0, pay: 0 };
  const now = Date.now();
  const materialMax = Math.max(1, Number(guildConstant("guild_hall_donate_limit", 10)) || 10);
  const materialInterval = Math.max(1000, Math.round((Number(guildConstant("immortal_gate_donate_time", 3600)) || 3600) * 1000));
  if (g.hall.donateDay !== todayKey(now)) {
    g.hall.donateDay = todayKey(now);
    g.hall.donateFreeUsed = 0;
    g.hall.donatePayUsed = 0;
    g.hall.donateAt = now;
  }
  if (!Number.isFinite(g.hall.donateAt)) g.hall.donateAt = now;
  let used = Number(g.hall.donateFreeUsed) || 0;
  const elapsed = Math.floor((now - Number(g.hall.donateAt)) / materialInterval);
  let free = Math.max(0, materialMax - used);
  if (free < materialMax && elapsed > 0) {
    const back = Math.min(elapsed, materialMax - free);
    used = Math.max(0, used - back);
    g.hall.donateFreeUsed = used;
    g.hall.donateAt = now;
    free = Math.max(0, materialMax - used);
  }
  // Client computes remaining = interval - (ServerTime - recoverMs). Reporting 0
  // while full makes that 0 as well, which triggers its timeout refresh in a tight
  // loop (observed ~9.4k requests/min). Report "now" while full so the countdown
  // simply reads a full interval and no polling storm occurs.
  const recoverTs = free >= materialMax ? now : (Number(g.hall.donateAt) || now);
  return { free: free, recoverMs: recoverTs, pay: Number(g.hall.donatePayUsed) || 0, max: materialMax };
}

function guildDonateTimesObj(t) {
  return {
    GuildMaterialFreeDonateTime: t.free,
    GuildMaterialFreeDonateRecoverTsMillis: t.recoverMs,
    GuildMaterialDailyPayDonateTime: t.pay
  };
}

// 仙门科技：节点等级/进度全部按 guild_tech_* 配置表推进。
function guildTechNodeInfo(g, nodeId) {
  const node = config.guildTechNode(nodeId);
  if (!node) return null;
  const st = g.tech.nodes[String(nodeId)] || { level: 0, progress: 0 };
  return {
    TechNodeId: Number(nodeId),
    TechLevel: Number(st.level) || 0,
    TechProgress: Math.max(0, Math.round(Number(st.progress) || 0)),
    TechNodeType: Number(node.tab_id) || 1,
    UseCount: 0
  };
}

function guildTechNtfObj(s) {
  const g = guildState(s);
  if (!g) return { TechInfos: [], SingleMarkNodeId: 0, Props: {}, TabProps: [] };
  return {
    TechInfos: config.guildTechNodes().map(function (n) { return guildTechNodeInfo(g, n.id); }).filter(Boolean),
    SingleMarkNodeId: Number(g.tech.markNodeId) || 0,
    Props: {},
    TabProps: config.guildTechTabs().map(function (t) {
      return { TabId: Number(t.id), Props: {} };
    })
  };
}

function guildTechDonateTimes(g) {
  const now = Date.now();
  const techMax = Math.max(1, Number(guildConstant("guild_tech_donate_limit", 30)) || 30);
  const interval = Math.max(1000, Number(guildConstant("guild_tech_donate_cd", 1200000)) || 1200000);
  if (g.tech.day !== todayKey(now)) {
    g.tech.day = todayKey(now);
    g.tech.freeUsed = 0;
    g.tech.payUsed = 0;
    g.tech.freeDonateAt = now;
  }
  if (!Number.isFinite(g.tech.freeDonateAt)) g.tech.freeDonateAt = now;
  let used = Number(g.tech.freeUsed) || 0;
  let free = Math.max(0, techMax - used);
  const elapsed = Math.floor((now - Number(g.tech.freeDonateAt)) / interval);
  if (free < techMax && elapsed > 0) {
    const back = Math.min(elapsed, techMax - free);
    used = Math.max(0, used - back);
    g.tech.freeUsed = used;
    g.tech.freeDonateAt = now;
    free = Math.max(0, techMax - used);
  }
  return {
    GuildTechFreeDonateTime: free,
    // Same client countdown formula as the hall: never report 0 while full.
    GuildTechFreeDonateRecoverTsMillis: free >= techMax ? now : (Number(g.tech.freeDonateAt) || now),
    GuildTechDailyPayDonateTime: Number(g.tech.payUsed) || 0,
    _max: techMax
  };
}

function guildLogPush(g, s, type, p1, p2) {
  g.logs.unshift({ LogType: Number(type) || 1, Param1: String(p1 || ""), Param2: String(p2 || ""), Timestamp: Date.now() });
  if (g.logs.length > 60) g.logs.length = 60;
  persistGuildRegistry();
}

function guildLogListObj(g) {
  const byType = {};
  (g.logs || []).forEach(function (l) {
    const k = String(l.LogType || 1);
    if (!byType[k]) byType[k] = { Infos: [] };
    const params = [];
    if (l.Param1) params.push(String(l.Param1));
    if (l.Param2) params.push(String(l.Param2));
    byType[k].Infos.push({
      LogType: Number(l.LogType) || 1,
      Timestamp: Number(l.Timestamp) || 0,
      Params: params,
      Position: ""
    });
  });
  return byType;
}

// ---- 塔防结算 / 通用事件 ----
// 客户端普通塔防关卡本身不上报结果，因此约定：
//   CSCommonEventUpdateBattlePassTimeReq.EventId 要么是 general_event.shijian_id
//   （其 battle_stage_id 指向 20001~20017），要么直接就是塔防关卡 id(20001+)。
const TOWER_STAGE_MIN = 20001;

function towerState(s) {
  if (!s.td || typeof s.td !== "object") s.td = { passed: [], dispatch: {} };
  if (!Array.isArray(s.td.passed)) s.td.passed = [];
  if (!s.td.dispatch || typeof s.td.dispatch !== "object") s.td.dispatch = {};
  if (!s.td.chests || typeof s.td.chests !== "object") s.td.chests = {};
  return s.td;
}

function resolveTowerStage(eventId) {
  const id = Number(eventId) || 0;
  if (!id) return 0;
  if (id >= TOWER_STAGE_MIN && config.towerStage(id)) return id;
  const ev = config.generalEventById(id);
  if (ev) {
    const stage = Number(ev.battle_stage_id) || 0;
    if (stage >= TOWER_STAGE_MIN) return stage;
  }
  return 0;
}

// CommonTaskEventData on the client is filled ONLY by SCNotifyCommonEventResp.
// TowerHostBundleScript needs the matching stage event in that list to report
// victory (otherwise td.passed/rewards never reach the server).
function commonEventStatusList(s) {
  const now = Date.now();
  const lvl = buildingLevel(s, 1001) || 1;
  const byStage = new Map();
  (config.generalEvents() || []).forEach(function (r) {
    if (Number(r.comp_type) !== 2) return;
    const stage = Number(r.battle_stage_id) || 0;
    if (stage < TOWER_STAGE_MIN || stage > 20017) return;
    if (Number(r.realm_level || 0) > lvl) return;
    const id = Number(r.shijian_id) || 0;
    if (!id) return;
    const prev = byStage.get(stage);
    if (prev && Number(prev.shijian_id) <= id) return;
    byStage.set(stage, r);
  });
  const out = [];
  byStage.forEach(function (r, stage) {
    const id = Number(r.shijian_id) || 0;
    const passed = eventPassed(s, id) || eventPassed(s, stage);
    const ms = Math.max(60, Number(r.time) || 1200) * 1000;
    out.push({
      EventId: id,
      StartTime: now,
      EndTime: now + ms,
      Status: passed ? 1 : 0,
      ExtraBatttleTime: passed ? 1 : 0
    });
  });
  return out;
}

function towerStageRewards(stageId) {
  const cfg = config.towerStage(stageId);
  if (!cfg) return [];
  return config.pairsToItems(cfg.reward);
}

// ---- 仙门成员 / 申请 ----
function guildMembers(g, s) {
  if (!Array.isArray(g.members) || !g.members.length) {
    g.members = [{ roleId: s.player.roleId, position: 1, joinTimestamp: g.joinTime || Date.now(), name: s.player.name }];
  }
  return g.members;
}

function guildMemberInfoObj(s, m) {
  const pos = Number(m.position) || 1;
  return {
    RoleId: Number(m.roleId),
    Position: pos === 1 ? 10 : pos,
    JoinTimestamp: Number(m.joinTimestamp) || 0,
    BattleScore: Number(m.battleScore) || playerCombatScore(s),
    LastUpdateTime: Date.now(),
    Name: m.name || (Number(m.roleId) === Number(s.player.roleId) ? s.player.name : "道友"),
    Icon: "",
    WeekDonate: Number(m.weekDonate) || 0,
    ProfessionId: Number(m.professionId) || 1,
    IsOnline: Number(m.roleId) === Number(s.player.roleId),
    Realm: Number(m.realm) || 1,
    ServerId: s.player.serverId,
    Sex: Number(m.sex) || 1,
    JulingzhenLevel: 1,
    CompositeActiveScore: Number(m.activeScore) || 0
  };
}

function guildApplyInfoObj(s, a) {
  return {
    RoleId: Number(a.roleId),
    ApplyTimestamp: Number(a.applyTimestamp) || Date.now(),
    BattleScore: Number(a.battleScore) || 1,
    Name: a.name || "道友",
    Icon: "",
    LastUpdateTime: Date.now(),
    IsOnline: false,
    ProfessionId: Number(a.professionId) || 1,
    SkinList: [],
    Sex: Number(a.sex) || 1,
    FromGuildId: Number(a.fromGuildId) || 0
  };
}

// Seed a couple of local bot applicants exactly once per guild (so a rejected
// applicant never reappears). Real cross-account applicants are added to the
// same list by CSGuildApplyJoinReq.
function guildApplyList(s) {
  const g = s.guild ? guildState(s) : null;
  if (!g) return [];
  if (!Array.isArray(g.applies)) g.applies = [];
  if (!g.appliesSeeded) {
    g.appliesSeeded = true;
    const joined = new Set(guildMembers(g, s).map(function (m) { return Number(m.roleId); }));
    const seeded = [
      { roleId: 910001, name: "云游道人", professionId: 1, sex: 1, battleScore: Math.round(playerCombatScore(s) * 0.9), applyTimestamp: Date.now() - 3600e3 },
      { roleId: 910002, name: "青竹客", professionId: 2, sex: 2, battleScore: Math.round(playerCombatScore(s) * 0.8), applyTimestamp: Date.now() - 1800e3 }
    ];
    seeded.forEach(function (a) {
      if (joined.has(Number(a.roleId))) return;
      if (!g.applies.some(function (x) { return Number(x.roleId) === Number(a.roleId); })) g.applies.push(a);
    });
    persistGuildRegistry();
    store.save();
  }
  return g.applies;
}

// ---- 新活跃 / 周星星 ----
function guildNewActiveState(g) {
  if (!g.newActive || typeof g.newActive !== "object") {
    g.newActive = { daily: 0, weekly: 0, dailyClaimedDay: "", weeklyClaimedWeek: "" };
  }
  const na = g.newActive;
  // Real activity is derived from what the player actually did in the guild
  // (donations, tech donations, hall upgrades) — never invented.
  let daily = 0;
  let weekly = 0;
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const monday = new Date(dayStart.getTime());
  const dow = (monday.getDay() + 6) % 7;
  monday.setDate(monday.getDate() - dow);
  (g.logs || []).forEach(function (l) {
    const ts = Number(l.Timestamp) || 0;
    const score = Number(l.LogType) === 2 ? 20 : (Number(l.LogType) === 4 ? 30 : 10);
    if (ts >= monday.getTime()) weekly += score;
    if (ts >= dayStart.getTime()) daily += score;
  });
  na.daily = daily;
  na.weekly = weekly;
  return na;
}

function weekStartMs(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const dow = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - dow);
  return d.getTime();
}

// ---- 域外天魔（GvG alliance boss） ----
function bossState(s) {
  if (!s.gvgBoss || typeof s.gvgBoss !== "object") {
    const diffs = config.bossDifficulties();
    const first = diffs[0] || {};
    s.gvgBoss = {
      day: "",
      attacks: 0,
      totalDamage: 0,
      maxDamage: 0,
      hardLevel: Number(first.hard) || 1,
      hardConfId: Number(first.key) || 10001,
      bossId: Number(first.monster) || 20001,
      claimedRewardIds: [],
      bonusLevel: 1,
      bonusProgress: 0,
      donateCount: 0,
      records: []
    };
  }
  const b = s.gvgBoss;
  const today = todayKey(Date.now());
  if (b.day !== today) {
    b.day = today;
    b.attacks = 0;
  }
  if (!Array.isArray(b.claimedRewardIds)) b.claimedRewardIds = [];
  if (!Array.isArray(b.records)) b.records = [];
  return b;
}

function bossAttackLimit() {
  // gvg_alliance_boss activity 没有“每日次数”字段，单机沙盒固定 5 次/日。
  return 5;
}

// ---- recharge / payment / first recharge (official common_gift + firstcharge tables) ----
function isoWeekKey(ms) {
  const d = new Date(ms);
  const day = (d.getDay() + 6) % 7; // Monday = 0
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - day + 3);
  const firstThu = new Date(d.getFullYear(), 0, 4);
  const week = 1 + Math.round(((d - firstThu) / 86400000 - 3 + ((firstThu.getDay() + 6) % 7)) / 7);
  return d.getFullYear() + "-W" + String(week).padStart(2, "0");
}

function monthKey(ms) {
  const d = new Date(ms);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}

function rechargeState(s, now) {
  const n = now || Date.now();
  if (!s.recharge || typeof s.recharge !== "object") s.recharge = {};
  const r = s.recharge;
  ["history", "daily", "weekly", "monthly", "activity", "firstRewards", "recentOrders"].forEach(function (k) {
    if (!r[k] || typeof r[k] !== "object") r[k] = {};
  });
  const day = todayKey(n);
  const week = isoWeekKey(n);
  const month = monthKey(n);
  if (r.day !== day) { r.day = day; r.daily = {}; }
  if (r.week !== week) { r.week = week; r.weekly = {}; }
  if (r.month !== month) { r.month = month; r.monthly = {}; }
  if (!Number.isFinite(Number(r.lastUpdate))) r.lastUpdate = 0;
  return r;
}

function giftBuyLimitBucket(gift) {
  const limit = Number(gift && gift.buy_limit) || 0;
  switch (limit) {
    case 1: return "history";
    case 2: return "daily";
    case 3: return "weekly";
    case 4: return "monthly";
    case 5: return "activity";
    default: return "history";
  }
}

function giftBuyLimitMax(gift) {
  const limit = Number(gift && gift.buy_limit) || 0;
  if (limit === 0) return Number.MAX_SAFE_INTEGER;
  return Math.max(0, Number(gift.buy_limit_param) || 0) || 1;
}

function rechargeGiftCount(s, gift) {
  const r = rechargeState(s, Date.now());
  const bucket = giftBuyLimitBucket(gift);
  return Number(r[bucket][String(gift.id)]) || 0;
}

function rechargeCounterObj(s) {
  const r = rechargeState(s, Date.now());
  const copy = function (o) {
    const out = {};
    Object.keys(o || {}).forEach(function (k) {
      const v = Number(o[k]) || 0;
      if (v > 0) out[String(k)] = v;
    });
    return out;
  };
  return {
    LastUpdateTime: Number(r.lastUpdate) || 0,
    History: copy(r.history),
    Daily: copy(r.daily),
    Weekly: copy(r.weekly),
    Monthly: copy(r.monthly),
    Activity: copy(r.activity)
  };
}

function firstChargeRows() {
  return config.rawTable("common_gift_tbfirstcharge") || [];
}

function firstChargeRowByProdId(prodId) {
  const key = String(prodId);
  return firstChargeRows().find(function (r) { return String(r.common_gift_id) === key; }) || null;
}

function firstRewardRec(s, prodId) {
  const r = rechargeState(s, Date.now());
  const key = String(prodId);
  if (!r.firstRewards[key] || typeof r.firstRewards[key] !== "object") {
    r.firstRewards[key] = { status: [0, 0], commonGift: 0, monthCard: 0, bp: 0 };
  }
  const rec = r.firstRewards[key];
  if (!Array.isArray(rec.status)) rec.status = [0, 0];
  if (rec.status.length < 2) rec.status = [Number(rec.status[0]) || 0, Number(rec.status[1]) || 0];
  return rec;
}

function firstRechargeStatusList(s) {
  return firstChargeRows().map(function (row) {
    const prodId = String(row.common_gift_id);
    const rec = firstRewardRec(s, prodId);
    return {
      ProdId: prodId,
      Status: [Number(rec.status[0]) || 0, Number(rec.status[1]) || 0],
      CommonGiftRewardStatus: Number(rec.commonGift) || 0,
      MonthCardRewardStatus: Number(rec.monthCard) || 0,
      BpRewardStatus: Number(rec.bp) || 0
    };
  });
}

function giftByBuyTypeParam(param) {
  const key = String(param || "");
  if (!key) return null;
  const gifts = config.rawTable("common_gift_tbcommongift") || [];
  return gifts.find(function (g) { return String(g.buy_type_param) === key; }) || null;
}

function grantRechargeGift(s, gift, times, opts) {
  const out = [];
  const o = opts || {};
  const count = Math.max(1, Number(times) || 1);
  const beforeSnap = buildQueue.queueStateSnapshot(s, config, Date.now());
  const beforeVipEnd = vip.vipEndTimeSec(s);
  const beforeVipExp = Number(s.items["40"]) || 0;
  const r = rechargeState(s, Date.now());
  const idKey = String(gift.id);
  const limit = Number(gift.buy_limit) || 0;
  if (limit > 0 && o.respectLimit !== false) {
    const have = rechargeGiftCount(s, gift);
    if (have + count > giftBuyLimitMax(gift)) return { ok: false, err: 2, items: [] };
  }
  const rewards = config.pairsToItems(gift.rewards);
  for (let t = 0; t < count; t++) {
    rewards.forEach(function (it) {
      addItem(s, it.ItemId, it.ItemNum);
      out.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
    });
  }
  // 付费礼包的 vip_exp 以道具 40（客户端 EItemCurrency.vip_exp）结算，
  // 与 PlayerData.VipExp / VipLv 的来源保持一致。
  const vipExpGain = Math.max(0, Number(gift.vip_exp) || 0) * count;
  if (vipExpGain > 0) {
    addItem(s, 40, vipExpGain);
    out.push({ ItemId: 40, ItemNum: vipExpGain });
  }
  const now = Date.now();
  r.history[idKey] = (Number(r.history[idKey]) || 0) + count;
  r.daily[idKey] = (Number(r.daily[idKey]) || 0) + count;
  r.weekly[idKey] = (Number(r.weekly[idKey]) || 0) + count;
  r.monthly[idKey] = (Number(r.monthly[idKey]) || 0) + count;
  r.activity[idKey] = (Number(r.activity[idKey]) || 0) + count;
  r.lastUpdate = now;
  if (firstChargeRowByProdId(idKey)) {
    const rec = firstRewardRec(s, idKey);
    rec.commonGift = 1;
  }
  const scoreItems = grantTotalChargeScore(s, gift, count);
  const orderId = o.orderId || ("local_" + now + "_" + (Object.keys(r.recentOrders).length + 1));
  r.recentOrders[orderId] = {
    ProdId: idKey,
    PayNumber: Math.max(1, Number(gift.price) || 0),
    PayType: String(o.payType || "LOCAL"),
    ts: now
  };
  // 礼包对应的特权卡（如 100904 -> 第二建造队列特权 101、100905 -> 第三建造队列特权 104）
  // 在发货时立即激活，并记录队列上限/特权卡状态是否发生变化，供响应中推送
  // SCPropUpdate / SCPrivilegeCardInfoNotify。注意礼包奖励道具在 addItem 时可能已
  // 提前激活特权卡，因此不能只看 activateGiftPrivilege().changed，必须比较前后快照。
  const privRes = buildQueue.activateGiftPrivilege(s, gift, count, config, now);
  const afterSnap = buildQueue.queueStateSnapshot(s, config, now);
  const queueChanged = afterSnap.count !== beforeSnap.count;
  const queuePrivilegeChanged = queueChanged || afterSnap.sig !== beforeSnap.sig;
  return {
    ok: true,
    err: 0,
    items: out,
    scoreItems: scoreItems,
    orderId: orderId,
    privilegeChanged: !!(privRes.changed || queuePrivilegeChanged),
    queueChanged: queueChanged,
    queuePrivilegeChanged: queuePrivilegeChanged,
    queueCount: afterSnap.count,
    vipChanged: vip.vipEndTimeSec(s) !== beforeVipEnd || (Number(s.items["40"]) || 0) !== beforeVipExp
  };
}

function firstRechargeClaim(s, prodId, rewardType, rewardId) {
  const key = String(prodId || "");
  const row = firstChargeRowByProdId(key);
  if (!row) return { ok: false, items: [] };
  const r = rechargeState(s, Date.now());
  if (!(Number(r.history[key]) > 0)) return { ok: false, items: [] };
  const rec = firstRewardRec(s, key);
  const type = Number(rewardType) || 0;
  const idx = Number(rewardId) || 0;
  let pairs = null;
  if (type === 2) {
    if (Number(rec.monthCard) === 1) return { ok: false, items: [] };
    pairs = row.month_card_rewards || [];
    rec.monthCard = 1;
  } else if (type === 3) {
    if (Number(rec.bp) === 1) return { ok: false, items: [] };
    pairs = row.battlepass_rewards || [];
    rec.bp = 1;
  } else if (idx === 0) {
    if (Number(rec.commonGift) === 1) return { ok: false, items: [] };
    rec.commonGift = 1;
    return { ok: true, items: [] };
  } else if (idx === 1) {
    if (Number(rec.status[0]) === 1) return { ok: false, items: [] };
    pairs = row.extra_rewards1 || [];
    rec.status[0] = 1;
  } else if (idx === 2) {
    if (Number(rec.status[1]) === 1) return { ok: false, items: [] };
    pairs = row.extra_rewards2 || [];
    rec.status[1] = 1;
  }
  if (!pairs) return { ok: false, items: [] };
  const items = config.pairsToItems(pairs);
  items.forEach(function (it) { addItem(s, it.ItemId, it.ItemNum); });
  return { ok: true, items: items };
}

function buyGift(body, times, respName) {
  const s = store.get();
  const giftId = Number(body && body.GiftId) || 0;
  const gift = giftId ? config.gift(giftId) : null;
  const items = [];
  let voucherRechargeGranted = false;
  const beforeSnap = buildQueue.queueStateSnapshot(s, config, Date.now());
  const beforeVipEnd = vip.vipEndTimeSec(s);
  const beforeVipExp = Number(s.items["40"]) || 0;
  let privilegeChanged = false;
  if (gift && !gift.delete) {
    const price = Number(gift.price) || 0;
    const buyType = Number(gift.buy_type) || 0;
    const isPaid = buyType === 1;
    const isVoucher = buyType === 0 && Number(gift.is_voucher) === 1;
    const timesN = Math.max(1, Number(times) || 1);
    if (!isPaid && !isVoucher) {
      if (!s.giftBought || typeof s.giftBought !== "object") s.giftBought = {};
      const bought = Number(s.giftBought[giftId]) || 0;
      const limit = Number(gift.buy_limit) || 0;
      if (limit === 0 || bought + timesN <= giftBuyLimitMax(gift)) {
        const rewards = config.pairsToItems(gift.rewards);
        for (let i = 0; i < timesN; i++) {
          rewards.forEach(function (r) {
            addItem(s, r.ItemId, r.ItemNum);
            items.push({ ItemId: r.ItemId, ItemNum: r.ItemNum });
          });
          s.giftBought[giftId] = (Number(s.giftBought[giftId]) || 0) + 1;
        }
        const priv = buildQueue.activateGiftPrivilege(s, gift, timesN, config, Date.now());
        if (priv.changed) privilegeChanged = true;
        store.save();
      }
    } else if (isVoucher || isPaid) {
      // Both voucher-cost gifts (buy_type=0,is_voucher=1) and paid gifts can
      // be settled with the voucher/代金券 currency when the player has enough;
      // the client only sends CSBuyGiftRewardReq for a paid gift after its
      // CheckVoucherBuy() passed (otherwise it goes through CSGMRecharge).
      const constRow = config.constant() || {};
      const voucherItem = Number(constRow.voucher_item) || 1;
      const voucherNumber = Number(constRow.voucher_number) || 1;
      const cost = Math.max(0, price * voucherNumber * timesN);
      const have = Number(s.items[String(voucherItem)]) || 0;
      const limit = Number(gift.buy_limit) || 0;
      const okLimit = limit === 0 || rechargeGiftCount(s, gift) + timesN <= giftBuyLimitMax(gift);
      if (okLimit && cost > 0 && have >= cost) {
        s.items[String(voucherItem)] = have - cost;
        if (s.items[String(voucherItem)] <= 0) delete s.items[String(voucherItem)];
        progressTrack.trackItemSpent(s, voucherItem, cost);
        const res = grantRechargeGift(s, gift, timesN, { payType: isPaid ? "VOUCHER_PAY" : "VOUCHER" });
        if (res.ok) {
          res.items.forEach(function (r) { items.push(r); });
          voucherRechargeGranted = true;
          if (res.privilegeChanged) privilegeChanged = true;
        }
        store.save();
      }
    }
    // Paid gifts without enough vouchers go through CSGMRecharge (or the
    // browser runtime's local payment bridge).
  }
  const out = [{ name: respName, obj: { Items: items, GiftId: giftId } }];
  if (items.length || voucherRechargeGranted) out.push(itemListPush(s));
  if (vip.vipEndTimeSec(s) !== beforeVipEnd || (Number(s.items["40"]) || 0) !== beforeVipExp) {
    out.push({ name: "SCRoleInfoUpdate", obj: { Role: roleInfo(s.player, s) } });
  }
  if (voucherRechargeGranted) {
    out.push({ name: "SCRechargeCounter", obj: rechargeCounterObj(s) });
    out.push({ name: "SCGetFirstRechargeStatus", obj: { FirstRecharge: firstRechargeStatusList(s) } });
    const actRows = (config.table("activity_control_tbactivityopen") || []).filter(function (a) { return !a.delete; });
    const selectedIds = new Set(selectedActivityRows(s, Number(s.player && s.player.serverId) || 1).map(function (a) { return Number(a.activy_id); }));
    const nowSec = Math.floor(Date.now() / 1000);
    const fresh = [];
    actRows.forEach(function (a) {
      if (!selectedIds.has(Number(a.activy_id))) return;
      const ids = activityGiftIds(Number(a.activy_id), Number(a.act_type));
      if (ids.indexOf(Number(giftId)) < 0) return;
      fresh.push(activityInfoObj(s, a, nowSec));
    });
    if (fresh.length) out.push({ name: "SCNotifyActivityInfo", obj: { Infos: fresh } });
  }
  const afterSnap = buildQueue.queueStateSnapshot(s, config, Date.now());
  const queueChanged = afterSnap.count !== beforeSnap.count;
  const queuePrivilegeChanged = queueChanged || afterSnap.sig !== beforeSnap.sig;
  if ((privilegeChanged || queuePrivilegeChanged) && gift) {
    out.push({ name: "SCPrivilegeCardInfoNotify", obj: social.privilegeNotify(s, String(giftId)) });
  }
  if (queuePrivilegeChanged) {
    out.push({ name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } });
  }
  if (voucherRechargeGranted) appendTaskChanges(s, out);
  return out;
}

// ---- SLG arena battle loop helpers (B4) ----
function arenaCfgId(body) {
  return Number(body && body.CfgId) > 1000 ? Number(body.CfgId) : 1001;
}

// The 3 opponents the client can attack; regenerated when the daily match
// refresh counter changes so "刷新对手" really changes the lineup.
function arenaDefendList(s, cfgId, forceRefresh) {
  const c = arenaCfgState(s, cfgId);
  if (forceRefresh || !Array.isArray(c.defendList) || !c.defendList.length) {
    const n = Math.max(0, Number(c.matchRefreshCnt) || 0);
    const base = Number(c.score) || 1000;
    const combat = playerCombatScore(s);
    const names = ["云中客", "青莲剑客", "无名散修", "沧海月明", "剑归南山", "听雨眠", "孤舟客", "栖霞子"];
    c.defendList = [0, 1, 2].map(function (i) {
      const idx = (n * 3 + i) % names.length;
      return {
        roleId: 900101 + i + n * 10,
        name: names[idx] + (n > 0 ? "·" + (n + 1) : ""),
        combat: Math.max(200, Math.round(combat * (0.82 + ((i + n) % 3) * 0.08))),
        score: Math.max(1, base - 30 * (i + 1) + (n % 3) * 5),
        rank: (Number(c.rank) || 1) + i + 1 + (n % 3),
        professionId: 1 + ((i + n) % 3),
        sex: 1
      };
    });
    store.save();
  }
  return c.defendList;
}

function arenaRankStruct(s, info) {
  return {
    RoleSimple: {
      RoleId: Number(info.roleId) || 0,
      Name: info.name || "道友",
      Icon: "",
      CombatScore: Number(info.combat) || 1,
      ProfessionId: Number(info.professionId) || 1,
      GuildId: 0,
      GuildName: "",
      GuildSimpleName: "",
      GuildPos: 0,
      Realm: 1,
      SkinList: [],
      Sex: Number(info.sex) || 1,
      JulingZhenLevel: 1,
      ServerId: s.player.serverId,
      LikeCount: 0,
      Age: 18,
      LastLoginTimeSec: 0,
      OrgServerId: s.player.serverId
    },
    Score: Number(info.score) || 1000,
    Rank: Number(info.rank) || 1,
    LickCnt: Number(info.lickCnt) || 0,
    MaxSoliderIdLevel: 1,
    ServerId: s.player.serverId
  };
}

// BattleRoleStructV2 for the arena preview / result screens.
function arenaBattleRole(s, info) {
  const fairies = info && info.isSelf
    ? (s.fairies || []).map(function (f, i) {
      return {
        PosId: i + 1,
        Fairy: { CfgId: Number(f.cfgId), Level: Number(f.level) || 1, StarNum: Number(f.star) || 1, StarStage: Number(f.starStage) || 0 },
        Soliders: {},
        SplitCpDetails: {}
      };
    })
    : [];
  return {
    RoleID: Number(info && info.roleId) || 0,
    Name: (info && info.name) || "道友",
    HeadUrl: "",
    ProfessionId: Number(info && info.professionId) || 1,
    ServerID: s.player.serverId,
    Combat: Number(info && info.combat) || 1,
    GuildName: s.guild ? s.guild.name : "",
    GuildSimpleName: s.guild ? (s.guild.simpleName || s.guild.name) : "",
    Skins: [],
    Sex: (Number(info && info.sex) === 1 || Number(info && info.sex) === 2) ? Number(info.sex) : 1,
    BattleFairyList: fairies,
    AvgSoldierLvl: 1,
    SoliderNum: 0,
    QueueProps: {},
    CpDetails: {},
    SoliderPercent: 100,
    BattleFormation: DEFAULT_FORMATION,
    MainCityLv: 1
  };
}

function arenaSettle(s, cfgId, defender) {
  const c = arenaCfgState(s, cfgId);
  const cfg = config.doufaArena(cfgId) || {};
  const maxAttacks = Number(cfg.attack_time) || 5;
  const left = maxAttacks - (Number(c.todayBattleCnt) || 0) + (Number(c.battleCntBuffer) || 0);
  if (left <= 0) return null;
  const atkCombat = playerCombatScore(s);
  const defCombat = Number(defender.combat) || 1;
  // Deterministic-ish outcome around the combat ratio (no RNG between restarts).
  const win = atkCombat >= defCombat;
  const oldRank = Number(c.rank) || 1;
  const oldScore = Number(c.score) || 1000;
  const delta = win ? 10 : -5;
  const newScore = Math.max(1, oldScore + delta);
  c.todayBattleCnt = (Number(c.todayBattleCnt) || 0) + 1;
  if (win) c.wins = (Number(c.wins) || 0) + 1;
  c.score = newScore;
  // Rank: better score beats the bot ladder.
  c.rank = Math.max(1, oldRank - (win ? 1 : 0) + (win ? 0 : 1));
  const selfInfo = {
    roleId: s.player.roleId,
    name: s.player.name,
    combat: atkCombat,
    score: newScore,
    rank: c.rank,
    professionId: s.player.professionId,
    sex: s.player.sex,
    isSelf: true
  };
  const rewards = [];
  if (!Array.isArray(c.records)) c.records = [];
  c.records.unshift({
    CurRankInfo: arenaRankStruct(s, defender),
    IsAttack: true,
    Win: win,
    SelfDeltaScore: delta,
    SelfDeltaRank: c.rank - oldRank,
    EnemyDeltaScore: -delta,
    EnemyDeltaRank: 0,
    BattleTimeMs: Date.now(),
    ConfigId: cfgId,
    SelfRankInfo: arenaRankStruct(s, selfInfo),
    SelfOldRank: oldRank,
    SelfOldScore: oldScore,
    EnemyOldRank: Number(defender.rank) || 0,
    EnemyOldScore: Number(defender.score) || 0
  });
  if (c.records.length > 20) c.records.length = 20;
  return { win: win, delta: delta, oldRank: oldRank, oldScore: oldScore, selfInfo: selfInfo, rewards: rewards, left: left - 1 };
}

// ---- activity rank ladder (P1-8) ----
function activitySelfScore(s, rankId) {
  if (Number(rankId) === 100201 || Number(rankId) === 100301) {
    return Number(arenaCfgState(s, 1001).score) || 1000;
  }
  // 其他排行用玩家真实战力作为分值，保证“自己”总在榜上。
  return playerCombatScore(s);
}

function activityRankLadder(s, rankId, count) {
  const selfScore = activitySelfScore(s, rankId);
  const selfId = Number(s.player.roleId);
  const n = Math.max(1, Math.min(30, count || 10));
  const rows = [];
  // Real accounts on this server (most recently active saves first).
  const realSaves = store.listSaveKeys().slice(0, 80);
  realSaves.forEach(function (key) {
    const st = store.peekSave(key);
    if (!st || !st.player || Number(st.player.roleId) === selfId) return;
    if (rows.some(function (r) { return Number(r.Player.RoleID) === Number(st.player.roleId); })) return;
    let score = playerCombatScore(st);
    if (Number(rankId) === 100201 || Number(rankId) === 100301) {
      score = Number(arenaCfgState(st, 1001).score) || 1000;
    }
    rows.push({
      Player: {
        RoleID: Number(st.player.roleId),
        Name: st.player.name || "道友",
        Icon: "",
        CombatScore: playerCombatScore(st),
        ClimbingLevel: 1,
        Realm: Number(st.player.realm) || 1,
        ProfessionId: Number(st.player.professionId) || 1,
        VipLevel: 0,
        SkinList: [],
        Sex: Number(st.player.sex) === 0 ? 0 : 1,
        JuLingZhenLevel: (st.radar && st.radar.level) || 1
      },
      ExtraVal: Math.max(1, Math.round(score)),
      Rank: 0
    });
  });
  // Fill the rest with local ladder opponents so a new server still shows a
  // populated board; bots always sit below the real accounts' own score.
  for (let i = 0; rows.length < n - 1 && i < n; i++) {
    const v = Math.max(1, Math.round(selfScore * (1.04 - i * 0.04)));
    rows.push({
      Player: {
        RoleID: 930001 + i,
        Name: "修士·" + (i + 1),
        Icon: "",
        CombatScore: Math.max(100, v),
        ClimbingLevel: 1,
        Realm: 1 + (i % 5),
        ProfessionId: 1 + (i % 3),
        VipLevel: 0,
        SkinList: [],
        Sex: 1,
        JuLingZhenLevel: 1
      },
      ExtraVal: v,
      Rank: 0
    });
  }
  rows.push({
    Player: {
      RoleID: selfId,
      Name: s.player.name,
      Icon: "",
      CombatScore: playerCombatScore(s),
      ClimbingLevel: 1,
      Realm: Number(s.player.realm) || 1,
      ProfessionId: Number(s.player.professionId) || 1,
      VipLevel: 0,
      SkinList: [],
      Sex: Number(s.player.sex) === 0 ? 0 : 1,
      JuLingZhenLevel: (s.radar && s.radar.level) || 1
    },
    ExtraVal: selfScore,
    Rank: 0
  });
  rows.sort(function (a, b) { return (b.ExtraVal || 0) - (a.ExtraVal || 0); });
  rows.forEach(function (r, i) { r.Rank = i + 1; });
  return rows;
}

function bookMarkObj(m) {
  return {
    Type: Number(m.Type) || 0,
    TypeApp: Number(m.TypeApp) || 0,
    Name: m.Name || "",
    Position: m.Position || { X: 0, Y: 0, Vwid: 1 },
    ExpireTimeMs: Number(m.ExpireTimeMs) || 0,
    CreateTimeMs: Number(m.CreateTimeMs) || Date.now(),
    Id: Number(m.Id) || 0,
    NeedNotify: !!m.NeedNotify,
    Level: Number(m.Level) || 0,
    IsRead: !!m.IsRead,
    NotifyTimeMs: Number(m.NotifyTimeMs) || 0,
    NodeType: Number(m.NodeType) || 0,
    Vwid: Number(m.Vwid) || 1,
    ServerId: Number(m.ServerId) || 0
  };
}

function bookMarkState(s) {
  if (!Array.isArray(s.bookmarks)) s.bookmarks = [];
  return s.bookmarks;
}

// ---- battle pass (战令) ----
function battlePassState(s) {
  if (!s.battlePass || typeof s.battlePass !== "object") s.battlePass = { exp: 0, claimed: [] };
  if (!Array.isArray(s.battlePass.claimed)) s.battlePass.claimed = [];
  // 战令经验来自真实行为：每个已领取的任务算 1 点（自愈，不依赖历史增量）。
  const claimedTasks = (s.tasks || []).filter(function (t) { return Number(t.status) === 2; }).length;
  s.battlePass.exp = Math.max(Number(s.battlePass.exp) || 0, claimedTasks);
  return s.battlePass;
}

// Battle pass exp comes from real actions only: claiming tasks.
function battlePassAddExp(s, n) {
  if (!(n > 0)) return;
  const bp = battlePassState(s);
  bp.exp = (Number(bp.exp) || 0) + n;
}

// ---- 每日要闻（地标小报）状态与生成 ----
// 客户端 DailyNewsData.MAX_VALID_DAY_OFFSET = 4，即最多回溯 5 天；
// 日期使用 YYYYMMDD 整数（客户端 IsShareDateValid 用同样的格式校验）。
const NEWS_DAY_MS = 86400000;
const NEWS_MAX_DAY_OFFSET = 4;

function newsDateInt(ms) {
  const d = new Date(ms);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

function newsAvailableDates(nowMs) {
  const out = [];
  for (let i = 0; i <= NEWS_MAX_DAY_OFFSET; i++) out.push(newsDateInt(nowMs - i * NEWS_DAY_MS));
  return out;
}

// 点赞结果持久化；小报正文本身不落盘（同日结果由日期种子确定，重启后一致）
function newsState(s) {
  if (!s.dailyNews || typeof s.dailyNews !== "object") s.dailyNews = {};
  const st = s.dailyNews;
  if (!st.likes || typeof st.likes !== "object") st.likes = {};
  if (!st.liked || typeof st.liked !== "object") st.liked = {};
  return st;
}

function newsSeed(dateInt) {
  let x = ((Number(dateInt) || 1) * 2654435761) % 2147483647;
  if (x <= 0) x += 2147483646;
  return function () {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}

// 报纸里的数字参数全部来自角色真实存档数据（不是编造的占位数字）：
// 战力、主殿等级、塔防通关数、竞技场胜场、背包种类数、仙门人数/等级。
function newsStatPool(s) {
  const hall = (s.buildings || []).find(function (b) { return Number(b.id) === 1001; });
  const pool = [
    playerCombatScore(s),
    hall ? (Number(hall.level) || 1) : 1,
    (s.td && Array.isArray(s.td.passed)) ? s.td.passed.length : 0,
    (s.arena && Number(s.arena.wins)) ? Number(s.arena.wins) : 0,
    Object.keys(s.items || {}).length
  ];
  if (s.guild) pool.push((s.guild.members || []).length, Number(s.guild.level) || 1);
  return pool;
}

function newsItemObj(s, row, dateInt, index, isHeadline, st) {
  const unit = Math.max(0, Number(row.unit_para) || 0);
  const clickType = Array.isArray(row.click_type) ? row.click_type : [];
  const stats = newsStatPool(s);
  // 每条新闻从不同的真实数字起步，避免整版都是同一个数字
  const offset = (Number(row.id) || 0) % stats.length;
  const args = [];
  const inner = [];
  for (let i = 0; i < unit; i++) {
    if (i === 0 && row.with_main_role) args.push(String(s.player.name || ""));
    else if (i === 0 && row.with_main_guild && s.guild) args.push(String(s.guild.name || ""));
    else args.push(String(stats[(i + offset) % stats.length]));
    const ct = Number(clickType[i]) || 0;
    inner.push(ct === 1 ? Number(s.player.roleId) : (ct === 2 && s.guild ? Number(s.guild.id) : 0));
  }
  const key = dateInt + ":" + index;
  const obj = {
    NewsId: Number(row.id),
    DisplayArgs: args,
    IsHeadline: !!isHeadline,
    LikeCount: Number(st.likes[key]) || 0,
    IsLiked: !!st.liked[key],
    StaticWeight: Number(row.rarity) || 1,
    InnerParamList: inner
  };
  if (row.with_main_role) obj.RoleSimple = arenaRoleSimple(s);
  return obj;
}

function newsReportObj(s, dateInt) {
  const st = newsState(s);
  const rows = config.dailyNewsRows();
  const date = Number(dateInt) || newsDateInt(Date.now());
  if (!rows.length) return { NewsDate: date, Items: [] };
  const rnd = newsSeed(date);
  const pool = rows.slice();
  const headCandidates = pool.filter(function (r) { return r.with_main_role; });
  const headList = headCandidates.length ? headCandidates : pool;
  const head = headList[Math.floor(rnd() * headList.length) % headList.length];
  const chosen = [head];
  const rest = pool.filter(function (r) { return Number(r.id) !== Number(head.id); });
  while (chosen.length < 5 && rest.length) {
    const k = Math.floor(rnd() * rest.length) % rest.length;
    chosen.push(rest.splice(k, 1)[0]);
  }
  return {
    NewsDate: date,
    Items: chosen.map(function (row, i) { return newsItemObj(s, row, date, i, i === 0, st); })
  };
}

// ---- 登天塔 · 仙盟同门进度 ----
// ChapterPassedCount 记录每章已通关人数（单机沙盒没有其他成员，真实值为 0 起算，
// 由未来登天塔战斗写入）；GuildPassedReward 是已领取的章节 id，必须持久化。
function guildClimbState(s) {
  if (!s.guild) return null;
  const g = guildState(s);
  if (!g.climb || typeof g.climb !== "object") g.climb = {};
  if (!g.climb.passed || typeof g.climb.passed !== "object") g.climb.passed = {};
  if (!Array.isArray(g.climb.claimed)) g.climb.claimed = [];
  return g.climb;
}

function guildClimbDetailsObj(s) {
  const c = guildClimbState(s);
  if (!c) return { ChapterPassedCount: {}, GuildPassedReward: [] };
  const passed = {};
  Object.keys(c.passed).forEach(function (k) { passed[Number(k)] = Number(c.passed[k]) || 0; });
  if (!Object.keys(passed).length) {
    // Derive chapter progress from real guild members' cleared tower stages
    // (chapter N requires its members to have cleared N tower stages).
    const g = guildState(s);
    const members = (g && g.members) || [];
    const towerCounts = [];
    members.forEach(function (m) {
      if (Number(m.roleId) === Number(s.player.roleId)) {
        towerCounts.push(((s.td && s.td.passed) || []).length);
        return;
      }
      const key = findSaveKeyByRoleId(m.roleId);
      const st = key ? store.peekSave(key) : null;
      if (st && st.td && Array.isArray(st.td.passed)) towerCounts.push(st.td.passed.length);
    });
    const chapters = config.climbingChapters().slice().sort(function (a, b) { return Number(a.id) - Number(b.id); });
    chapters.forEach(function (ch, idx) {
      const count = towerCounts.filter(function (n) { return n > idx; }).length;
      if (count > 0) passed[Number(ch.id)] = count;
    });
  }
  return { ChapterPassedCount: passed, GuildPassedReward: c.claimed.slice() };
}

// ---- 社交点赞（跨玩家）----
// 单机世界只有本角色，没有任何其他真实玩家会给本角色点赞；这里如实记录/同步
// 本角色收到的点赞数（当前为 0 起算），不用编造的机器人点赞充数。
// ---- 道侣 / 双修 social relationship system ----
function ensureCouple(s) {
  if (!s.couple || typeof s.couple !== "object") s.couple = {};
  const c = s.couple;
  ["invites", "receivedInvites", "gifts", "recivedRewards", "shareInvites", "achievements"].forEach(function (k) {
    if (!Array.isArray(c[k])) c[k] = [];
  });
  if (!c.boat || typeof c.boat !== "object") c.boat = {};
  ["partnerRoleId", "startTime", "progress", "mutualAidCount", "sendGiftCount", "helpMutualAidCount",
    "divorceStatus", "divorceCount", "title", "lastGiftTime", "lastAidTime"].forEach(function (k) {
    if (!Number.isFinite(Number(c[k]))) c[k] = 0;
  });
  if (typeof c.partnerName !== "string") c.partnerName = "";
  return c;
}

function shuangxiuConstant() {
  const rows = config.rawTable("shuangxiu_tbshuangxiuconstant");
  return (Array.isArray(rows) ? rows[0] : rows) || {};
}

function roleSimpleStruct(st, online) {
  const p = (st && st.player) || {};
  const guild = st && st.guild;
  return {
    RoleId: Number(p.roleId) || 0,
    Name: p.name || "道友",
    Icon: "",
    CombatScore: playerCombatScore(st || {}),
    ProfessionId: (Number(p.professionId) || 0) || 1,
    GuildId: guild ? Number(guild.id) || 0 : 0,
    GuildName: guild ? (guild.name || "") : "",
    GuildSimpleName: guild ? (guild.simpleName || String(guild.name || "").slice(0, 2)) : "",
    GuildPos: 0,
    Realm: Number(p.realm) || 1,
    SkinList: [],
    Sex: (Number(p.sex) === 0 || Number(p.sex) === 1) ? Number(p.sex) : 1,
    JulingZhenLevel: (st && st.radar && st.radar.level) || 1,
    ServerId: Number(p.serverId) || 1,
    OrgServerId: Number(p.serverId) || 1,
    LikeCount: Number(st && st.social && st.social.likeCount) || 0,
    Age: 18,
    LastLoginTimeSec: Math.floor((Number(st && st.lastLogin) || 0) / 1000),
    IsOnline: !!online,
    CoupleRoleId: Number(st && st.couple && st.couple.partnerRoleId) || 0
  };
}

function couplePlaceholderSimple(roleId, name, coupleId) {
  return {
    RoleId: Number(roleId) || 0,
    Name: name || "道友",
    Icon: "",
    CombatScore: 1,
    ProfessionId: 1,
    GuildId: 0,
    GuildName: "",
    GuildSimpleName: "",
    GuildPos: 0,
    Realm: 1,
    SkinList: [],
    Sex: 1,
    JulingZhenLevel: 1,
    ServerId: 1,
    OrgServerId: 1,
    LikeCount: 0,
    Age: 18,
    LastLoginTimeSec: 0,
    IsOnline: false,
    CoupleRoleId: Number(coupleId) || 0
  };
}

function offlinePlayerInfo(roleId) {
  const rid = Number(roleId) || 0;
  if (rid <= 0) return null;
  const key = findSaveKeyByRoleId(rid);
  if (!key) return null;
  const st = store.peekSave(key);
  return st ? { key: key, state: st } : null;
}

function coupleInviteStruct(rec, selfRoleId, partnerName) {
  const info = offlinePlayerInfo(rec.roleId);
  const other = info && info.state ? roleSimpleStruct(info.state, false) : couplePlaceholderSimple(rec.roleId, rec.name || partnerName, selfRoleId);
  return {
    roleSimple: other,
    content: String(rec.content || ""),
    StartTimeMs: Number(rec.ts) || 0
  };
}

function coupleInfoObj(s, ctx) {
  const c = ensureCouple(s);
  const slg = s.slg || {};
  let partnerSimple = null;
  let couplePosition = { X: 0, Y: 0, Vwid: Number(slg.worldId) || 1 };
  let online = false;
  if (c.partnerRoleId) {
    const info = offlinePlayerInfo(c.partnerRoleId);
    if (info && info.state) {
      online = !!(ctx && typeof ctx.isRoleOnline === "function" && ctx.isRoleOnline(c.partnerRoleId));
      partnerSimple = roleSimpleStruct(info.state, online);
      const pslg = info.state.slg || {};
      couplePosition = { X: Number(pslg.x) || 0, Y: Number(pslg.y) || 0, Vwid: Number(pslg.worldId) || 1 };
      if (!c.partnerName && info.state.player) c.partnerName = info.state.player.name || "";
    } else {
      partnerSimple = couplePlaceholderSimple(c.partnerRoleId, c.partnerName, s.player.roleId);
    }
  }
  const now = Date.now();
  const selfPos = { X: Number(slg.x) || 0, Y: Number(slg.y) || 0, Vwid: Number(slg.worldId) || 1 };
  const obj = {
    Progress: Number(c.progress) || 0,
    InviteList: c.invites.map(function (r) { return coupleInviteStruct(r, s.player.roleId, ""); }),
    IntivedList: c.receivedInvites.filter(function (r) { return !r.share; }).map(function (r) { return coupleInviteStruct(r, s.player.roleId, ""); }),
    MutualAidCount: Number(c.mutualAidCount) || 0,
    SendGiftCount: Number(c.sendGiftCount) || 0,
    DivorceStatus: Number(c.divorceStatus) || 0,
    MutualAidStatus: 0,
    IsOnline: online,
    StartTimeMs: Number(c.startTime) || 0,
    GiftRecords: c.gifts.map(function (g) {
      return { SendGiftRoleId: Number(g.roleId) || 0, SendGiftTimeMs: Number(g.ts) || 0, Progress: Number(g.progress) || 0 };
    }),
    HelpMutualAidCount: Number(c.helpMutualAidCount) || 0,
    NeedHelpCoupleSpeedUp: false,
    ShareIntivedList: c.receivedInvites.filter(function (r) { return !!r.share; }).map(function (r) { return coupleInviteStruct(r, s.player.roleId, ""); }),
    SelfPosition: selfPos,
    CouplePosition: couplePosition,
    RecivedRewardList: (c.recivedRewards || []).map(Number),
    DivorceCount: Number(c.divorceCount) || 0
  };
  if (partnerSimple) obj.CoupleRoleSimple = partnerSimple;
  return obj;
}

function coupleInfoPush(s, ctx) {
  return { name: "SCQueryCoupleInfoResp", obj: coupleInfoObj(s, ctx) };
}

function withOtherState(roleId, fn) {
  const key = findSaveKeyByRoleId(roleId);
  if (!key) return null;
  return store.runWithSave(key, function () {
    const st = store.get();
    if (!st) return null;
    const r = fn(st);
    store.save();
    return r === undefined ? true : r;
  });
}

function coupleBoatObj(ownerSt, viewerSt, ctx) {
  const oc = ensureCouple(ownerSt);
  const boat = oc.boat || {};
  const slg = ownerSt.slg || {};
  const rewards = config.pairsToItems(boat.rewards || shuangxiuConstant().shuangxiu_xianzhou_reward || []);
  const now = Date.now();
  const endMs = Number(boat.endTime) || 0;
  return {
    NodeId: Number(boat.nodeId) || 1,
    EndTimeMs: endMs,
    StartTimeMs: Number(boat.startTime) || 0,
    TotalTimeMs: Number(boat.totalTimeMs) || 0,
    CfgId: Number(boat.cfgId) || 3001,
    BoatType: 1,
    BoatIdx: Number(boat.boatIdx) || 1,
    OwnerRoleId: Number(ownerSt.player.roleId) || 0,
    GuardRoleId: Number(oc.partnerRoleId) || 0,
    Vwid: Number(slg.worldId) || 1,
    pos: { X: Number(boat.x) || Number(slg.x) || 15, Y: Number(boat.y) || Number(slg.y) || 15, Vwid: Number(slg.worldId) || 1 },
    Rewards: rewards,
    RobRewards: [],
    RobCount: 0,
    RefreshCount: Number(boat.refreshCount) || 0,
    roleSimple: roleSimpleStruct(ownerSt, !!(ctx && typeof ctx.isRoleOnline === "function" && ctx.isRoleOnline(ownerSt.player.roleId))),
    RoleList: viewerSt && Number(viewerSt.player.roleId) !== Number(ownerSt.player.roleId) ? [roleSimpleStruct(viewerSt, true)] : [],
    IsFromShare: false,
    IsReceived: false,
    IsDoubleReward: false
  };
}

function socialState(s) {
  if (!s.social || typeof s.social !== "object") s.social = {};
  const st = s.social;
  if (!(Number(st.likeCount) >= 0)) st.likeCount = 0;
  if (!(Number(st.lastSync) >= 0)) st.lastSync = 0;
  return st;
}

// ---- cross-server / alliance shared world helpers ----
function realRoleEntries() {
  const out = [];
  const seen = new Set();
  store.listSaveKeys().forEach(function (key) {
    const st = store.peekSave ? store.peekSave(key) : null;
    if (!st || !st.player) return;
    const rid = Number(st.player.roleId) || 0;
    if (!rid || seen.has(rid)) return;
    seen.add(rid);
    const g = st.guild || null;
    out.push({
      key: key,
      state: st,
      roleId: rid,
      name: st.player.name || ("道友" + rid),
      serverId: Number(st.player.serverId) || 1,
      combat: playerCombatScore(st),
      guildId: g ? Number(g.id) || 0 : 0,
      guildName: g ? (g.name || "") : "",
      guildSimpleName: g ? (g.simpleName || String(g.name || "").slice(0, 2)) : ""
    });
  });
  return out;
}

function realRoleById(roleId) {
  const rid = Number(roleId) || 0;
  if (!rid) return null;
  return realRoleEntries().find(function (r) { return r.roleId === rid; }) || null;
}

function realRoleSimple(entry, online) {
  if (!entry) return couplePlaceholderSimple(0, "", 0);
  return roleSimpleStruct(entry.state, online);
}

function realGuildEntries() {
  const map = new Map();
  realRoleEntries().forEach(function (r) {
    if (!r.guildId) return;
    const g = r.state.guild || {};
    if (!map.has(r.guildId)) {
      map.set(r.guildId, {
        guildId: r.guildId,
        name: g.name || r.guildName || ("仙门" + r.guildId),
        simpleName: g.simpleName || r.guildSimpleName || String(g.name || "").slice(0, 2),
        level: Number(g.level) || 1,
        flagId: Number(g.flagId) || 1,
        flagColor: Number(g.flagColor) || 0,
        serverId: r.serverId,
        combat: 0,
        members: 0
      });
    }
    const grp = map.get(r.guildId);
    grp.combat += r.combat;
    grp.members += 1;
  });
  const list = Array.from(map.values());
  list.sort(function (a, b) { return b.combat - a.combat; });
  list.forEach(function (g, i) { g.rank = i + 1; });
  return list;
}

function guildEntrySimple(g, serverId) {
  if (!g) return null;
  return {
    GuildId: Number(g.guildId) || 0,
    GuildName: g.name || "",
    GuildSimpleName: g.simpleName || String(g.name || "").slice(0, 2),
    GuildFlagId: Number(g.flagId) || 1,
    GuildFlagColor: Number(g.flagColor) || 0,
    GuildRegionColor: 0,
    ServerId: Number(g.serverId || serverId || 1),
    OrgServerId: Number(g.serverId || serverId || 1),
    GuildLevel: Number(g.level) || 1,
    GuildSect: 1,
    GuildBannerColor: 0,
    CombatScore: Number(g.combat) || 0,
    Score: Number(g.combat) || 0,
    Rank: Number(g.rank) || 0
  };
}

function serverTotals() {
  const roles = realRoleEntries();
  const guilds = realGuildEntries();
  const byServer = {};
  [1, 2].forEach(function (sid) {
    const list = roles.filter(function (r) { return r.serverId === sid; }).sort(function (a, b) { return b.combat - a.combat; });
    const gList = guilds.filter(function (g) { return g.serverId === sid; }).sort(function (a, b) { return b.combat - a.combat; });
    byServer[sid] = {
      serverId: sid,
      roles: list,
      guilds: gList,
      topRole: list[0] || null,
      topGuild: gList[0] || null,
      totalScore: list.reduce(function (a, r) { return a + r.combat; }, 0),
      championCount: list.length
    };
  });
  return { roles: roles, guilds: guilds, byServer: byServer };
}

function throneNowRange() {
  const nowSec = Math.floor(Date.now() / 1000);
  const dayStart = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000);
  return { nowSec: nowSec, startSec: dayStart, endSec: dayStart + 7 * 86400 };
}

function throneStatusObj(selfServerId, vwid) {
  const r = throneNowRange();
  const totals = serverTotals();
  const defSid = Number(vwid) === 2 ? 2 : (Number(selfServerId) === 2 ? 2 : 1);
  const invSid = defSid === 1 ? 2 : 1;
  const defTop = totals.byServer[defSid] && totals.byServer[defSid].topGuild;
  const invTop = totals.byServer[invSid] && totals.byServer[invSid].topGuild;
  return {
    StartSec: r.startSec,
    EndSec: r.endSec,
    StatusInt: 1,
    SelfRegionIdForAttack: invSid,
    CrossStatusInt: 1,
    CrossStartSec: r.startSec,
    CrossEndSec: r.endSec,
    InvadeServerId: invSid,
    DefenderServerId: defSid,
    InvadeVwid: invSid,
    CrossInvadeKingGuildId: invTop ? invTop.guildId : 0,
    CrossOccupyKingGuildId: defTop ? defTop.guildId : 0,
    CrossTournamentStartSec: r.startSec + 3600,
    CrossCfgActId: 1001,
    CrossRoundIdx: 1,
    SeasonTeamSelfRegionIdForAttack: invSid
  };
}

function throneServerUnitObj(sid) {
  const totals = serverTotals();
  const info = totals.byServer[Number(sid)] || { topRole: null, championCount: 0 };
  return {
    ServerId: Number(sid),
    Vwid: Number(sid),
    ServerChampionCount: info.championCount || 0,
    KingRoleInfo: info.topRole ? roleSimpleStruct(info.topRole.state, false) : couplePlaceholderSimple(0, "", 0)
  };
}

function throneCrossMatchObj() {
  const r = throneNowRange();
  const totals = serverTotals();
  const s1 = totals.byServer[1];
  const s2 = totals.byServer[2];
  const units = {};
  units["1"] = throneServerUnitObj(1);
  units["2"] = throneServerUnitObj(2);
  return {
    CfgActId: 1001,
    StartTime: r.startSec,
    EndTime: r.endSec,
    RoundIdx: 1,
    ServerCount: 2,
    RoundInfoList: [{
      RoundIdx: 1,
      InfoList: [{
        MatchId: "1001-1-1",
        WinnerServerId: (s1.totalScore >= s2.totalScore) ? 1 : 2,
        LeftServerId: 1,
        RightServerId: 2,
        InvadeServerId: 2,
        LeftTotalScore: Number(s1.totalScore) || 0,
        RightTotalScore: Number(s2.totalScore) || 0
      }]
    }],
    TournamentServerInfo: units
  };
}

function throneThroneNodeObj(s, vwid) {
  const totals = serverTotals();
  const sid = Number(vwid) === 2 ? 2 : (Number(s.player.serverId) === 2 ? 2 : 1);
  const info = totals.byServer[sid] || {};
  const occGuild = info.topGuild || null;
  const king = info.topRole || null;
  const status = throneStatusObj(s.player.serverId, sid);
  const guildRankInfoList = (info.guilds || []).slice(0, 10).map(function (g) {
    return {
      GuildSimpleInfo: guildEntrySimple(g, sid),
      OccupyWinMs: g === occGuild ? 3600000 : 0,
      OccupyMs: g === occGuild ? 3600000 : 0
    };
  });
  const crossOccupyList = [1, 2].map(function (cs) {
    const u = totals.byServer[cs] || {};
    return { ServerId: cs, OccupyWinMs: (u.totalScore || 0) * 1000, OccupyMs: 3600000 };
  });
  const slg = s.slg || {};
  return {
    GuildId: occGuild ? occGuild.guildId : 0,
    GuildName: occGuild ? occGuild.name : "",
    RW_EliteNpcNum: 0,
    RW_NormalNpcNum: 0,
    GuildRankInfoList: guildRankInfoList,
    RegionId: sid,
    RW_InvaderLeftNum: 0,
    OccupyGuildInfo: occGuild ? guildEntrySimple(occGuild, sid) : null,
    ThroneStatusInfo: status,
    OccupyRoleInfo: king ? roleSimpleStruct(king.state, false) : couplePlaceholderSimple(0, "", 0),
    ThroneFirstOccupyMs: Date.now() - 3600000,
    KingRoleInfo: king ? roleSimpleStruct(king.state, false) : couplePlaceholderSimple(0, "", 0),
    LastTempOccupyGuildId: 0,
    NowOccupyGuildWinSec: 3600,
    Vwid: sid,
    CrossFightingServerId: sid === 1 ? 2 : 1,
    CrossServerOccupyList: crossOccupyList,
    CrossOccupyKingGuildInfo: occGuild ? guildEntrySimple(occGuild, sid) : null,
    NowOccupyServerWinMs: 3600000,
    pos: { X: Number(slg.homeX) || 15, Y: Number(slg.homeY) || 15, Vwid: sid }
  };
}

function roleCardFromEntry(entry, officeId, startMs, endMs) {
  return {
    RoleInfo: roleSimpleStruct(entry.state, false),
    TimeStartMs: Number(startMs) || 0,
    TimeEndMs: Number(endMs) || 0,
    OfficeId: Number(officeId) || 0
  };
}

function crossThroneRankEntries() {
  const totals = serverTotals();
  return totals.roles.slice().sort(function (a, b) { return b.combat - a.combat; }).map(function (r, i) {
    return {
      Score: r.combat,
      Rank: i + 1,
      RoleSimple: roleSimpleStruct(r.state, false),
      entry: r
    };
  });
}

function crossThroneActivityRow(actId) {
  const rows = config.rawTable("gvg_cross_tbcrossactivity") || [];
  return rows.find(function (r) { return Number(r.id) === Number(actId); }) || rows[0] || null;
}

function crossThroneScoreRewardRows() {
  return config.rawTable("gvg_cross_tbcrosssinglerankreward") || [];
}

function crossThroneWinServerId() {
  const totals = serverTotals();
  return (totals.byServer[1].totalScore >= totals.byServer[2].totalScore) ? 1 : 2;
}

function gvgTaskModuleState(s, module) {
  const ws = world.data().gvg;
  const rid = String(s.player.roleId);
  if (!ws.tasks[rid] || typeof ws.tasks[rid] !== "object") ws.tasks[rid] = { modules: {} };
  if (!ws.tasks[rid].modules || typeof ws.tasks[rid].modules !== "object") ws.tasks[rid].modules = {};
  const key = String(module);
  if (!ws.tasks[rid].modules[key] || typeof ws.tasks[rid].modules[key] !== "object") {
    ws.tasks[rid].modules[key] = { status: {}, scoreTook: [], vipScoreTook: [] };
  }
  const m = ws.tasks[rid].modules[key];
  if (!m.status || typeof m.status !== "object") m.status = {};
  if (!Array.isArray(m.scoreTook)) m.scoreTook = [];
  if (!Array.isArray(m.vipScoreTook)) m.vipScoreTook = [];
  return m;
}

function gvgTaskRowsForModule(module) {
  const groups = config.rawTable("gvg_task_tbgvgtaskgroup") || [];
  if (Number(module) > 0) {
    const row = groups.find(function (g) { return Number(g.group_id) === Number(module); });
    if (row) return { groupId: Number(row.group_id), taskIds: (row.group_task || []).map(Number) };
  }
  const main = (config.rawTable("gvg_task_tbgvgtaskmaintask") || [])[0];
  if (!Number(module) && main) return { groupId: 1, taskIds: (main.group_task || []).map(Number) };
  const first = groups[0];
  return first ? { groupId: Number(first.group_id), taskIds: (first.group_task || []).map(Number) } : { groupId: 1, taskIds: [] };
}

function gvgTaskBeans(s, module) {
  const rows = gvgTaskRowsForModule(module);
  const mod = gvgTaskModuleState(s, module);
  const tasks = rows.taskIds.map(function (tid, idx) {
    if (mod.status[String(tid)] === undefined) mod.status[String(tid)] = idx < 3 ? 1 : 0;
    const st = Number(mod.status[String(tid)]) || 0;
    return {
      GroupId: rows.groupId,
      TaskId: tid,
      TaskVal: st >= 1 ? 1 : 0,
      Status: st,
      PersistId: tid
    };
  });
  return { rows: rows, mod: mod, tasks: tasks };
}

function gvgScoreItemId() {
  const rows = config.rawTable("gvg_task_tbgvgtaskconstant") || [];
  const row = rows[0] || {};
  const item = Object.keys(row).length ? row.gvg_main_task_score_item : 149;
  const fromConst = config.constant() || {};
  return Number(item) || Number(fromConst.gvg_main_task_score_item) || 149;
}

function gvgScore(s) {
  return Number(s.items[String(gvgScoreItemId())]) || 0;
}

function gvgScoreRewardRows() {
  return config.rawTable("gvg_task_tbgvgactivityreward") || [];
}

function rallySimpleObj(rec) {
  const joined = Array.isArray(rec.joined) ? rec.joined : [];
  const roles = joined.map(function (m) {
    const entry = realRoleById(Number(m.roleId));
    return entry ? roleSimpleStruct(entry.state, false) : couplePlaceholderSimple(m.roleId, m.name, 0);
  });
  return {
    RallyStartTsMillis: Number(rec.startTs) || Date.now(),
    RallyWaitTimeMillis: Number(rec.waitMs) || 300000,
    WorkType: Number(rec.workType) || 1,
    JoinedArmyList: joined.map(function (m) { return Number(m.armyId) || 0; }),
    JoinedRoleList: joined.map(function (m) { return Number(m.roleId) || 0; }),
    RallyPosX: Number(rec.x) || 0,
    RallyPosY: Number(rec.y) || 0,
    TargetPosX: Number(rec.targetX) || 0,
    TargetPosY: Number(rec.targetY) || 0,
    ProfessionIds: joined.map(function () { return 1; }),
    TargetTargetId: Number(rec.nodeId) || 0,
    HappenVwid: Number(rec.vwid) || 1,
    ArmyArrivingTs: joined.map(function (m) { return Number(m.arriveAt) || 0; }),
    JoinedRoleInfoList: roles,
    RallyTypeId: Number(rec.rallyTypeId) || 1,
    TargetSimpleInfo: {
      TargetNodeType: Number(rec.targetNodeType) || 1,
      TargetNodeMetaId: Number(rec.targetNodeMetaId) || 0,
      CityRoleId: 0,
      RoleCitySkinId: 0,
      JuLingZhenLevel: 1,
      CityRoleName: "",
      CityRoleSex: 1,
      ExtraInfoMap: {}
    },
    MaxTeamCount: Number(rec.maxTeamCount) || 5
  };
}

function mapArmyProgressFromRally(rec, member, now) {
  const entry = realRoleById(Number(member.roleId));
  const combat = entry ? entry.combat : 1000;
  return {
    Id: Number(member.armyId) || 0,
    CityId: 0,
    OwnerId: Number(member.roleId) || 0,
    StartTime: Number(member.marchStartMs) || Number(rec.startTs) || now,
    UpdateTime: now,
    RemainTime: Math.max(0, (Number(member.arriveAt) || now) - now),
    OriginalTotalTime: Math.max(1000, (Number(member.arriveAt) || now) - (Number(member.marchStartMs) || Number(rec.startTs) || now)),
    Type: 1,
    WorkType: Number(rec.workType) || 1,
    StartX: Number(rec.x) || 0,
    StartY: Number(rec.y) || 0,
    EndX: Number(rec.targetX) || 0,
    EndY: Number(rec.targetY) || 0,
    Head: "",
    CurrExploitAmount: 0,
    MaxExploitAmount: 0,
    CurrExploitSpeed: 0,
    SpeedRatio: 1,
    ParentArmyOwnerId: Number(rec.leaderRoleId) || 0,
    ResMetaId: Number(rec.targetNodeMetaId) || 0,
    TargetNodeType: Number(rec.targetNodeType) || 1,
    TargetName: "",
    RallyArmyWorkType: Number(rec.workType) || 1,
    EndTsMillis: Number(member.arriveAt) || now,
    TargetNodeId: Number(rec.nodeId) || 0,
    ProfessionId: entry ? Number(entry.state.player.professionId) || 1 : 1,
    Vwid: Number(rec.vwid) || 1,
    CombatScore: combat,
    RoleName: member.name || (entry ? entry.name : "")
  };
}

function rallyDetailObj(rec, now) {
  const joined = Array.isArray(rec.joined) ? rec.joined : [];
  const armyInfos = joined.map(function (m) { return mapArmyProgressFromRally(rec, m, now); });
  const playerInfos = joined.map(function (m) {
    const entry = realRoleById(Number(m.roleId));
    return entry ? roleSimpleStruct(entry.state, false) : couplePlaceholderSimple(m.roleId, m.name, 0);
  });
  return {
    BelongGuild: Number(rec.leaderGuildId) || 0,
    ArmyInfos: armyInfos,
    RallyTargetInfo: {
      Id: Number(rec.nodeId) || 0,
      X: Number(rec.targetX) || 0,
      Y: Number(rec.targetY) || 0,
      MapNodeType: Number(rec.targetNodeType) || 1
    },
    PlayerInfos: playerInfos,
    HappenVwid: Number(rec.vwid) || 1
  };
}

function helpDailyState(s) {
  const ws = world.data();
  const rid = String(s.player.roleId);
  const day = todayKey(Date.now());
  if (!ws.help.daily[rid] || ws.help.daily[rid].day !== day) {
    ws.help.daily[rid] = { day: day, count: 0 };
  }
  return ws.help.daily[rid];
}

function pushGuildFrame(ctx, s, frames) {
  if (!ctx || typeof ctx.pushToRole !== "function" || !s.guild || !Array.isArray(s.guild.members)) return;
  const rid = Number(s.player.roleId);
  s.guild.members.forEach(function (m) {
    const mid = Number(m.roleId) || 0;
    if (mid && mid !== rid) ctx.pushToRole(mid, frames);
  });
}

function seasonState() {
  return world.data().season;
}

function seasonDaoHall(s) {
  const se = seasonState();
  const rid = String(s.player.roleId);
  const day = todayKey(Date.now());
  if (!se.daoHalls[rid] || typeof se.daoHalls[rid] !== "object") {
    se.daoHalls[rid] = { daoId: 1, unlocked: [1, 2, 3, 4, 5, 6], dailyDay: "", law: {} };
  }
  const hall = se.daoHalls[rid];
  if (!Array.isArray(hall.unlocked)) hall.unlocked = [1, 2, 3, 4, 5, 6];
  if (!hall.law || typeof hall.law !== "object") hall.law = {};
  hall._today = day;
  return hall;
}

function seasonDaoHallObj(s) {
  const hall = seasonDaoHall(s);
  const day = todayKey(Date.now());
  return {
    DaoId: Number(hall.daoId) || 1,
    SkinId: 1,
    UnlockedDaoIds: hall.unlocked.map(Number),
    CanClaimDailyReward: hall.dailyDay !== day,
    DailyRewardClaimTimeSec: Number(hall.dailyClaimTimeSec) || 0,
    WaitDailyRewardOpenLeftTimeMs: 0
  };
}

function seasonLawObj(daoId, law) {
  return {
    DaoId: Number(daoId) || 1,
    StartTimeSec: Number(law && law.startTimeSec) || 0,
    EndTimeSec: Number(law && law.endTimeSec) || 0,
    CooldownEndTimeSec: Number(law && law.cooldownEndTimeSec) || 0
  };
}

function s2ExchangeRows() {
  return (config.rawTable("season_tbs2seasonresourceexchange") || []).filter(function (r) {
    return Number(r.season_id) === 2;
  });
}

function s2ExchangeStruct(row, rec) {
  const ratio = Number(row.exchange_ratio) || 30;
  return {
    StartTimeMs: Number(rec && rec.startMs) || 0,
    EndTimeMs: Number(rec && rec.endMs) || 0,
    ProduceSpeedX10000: 10000,
    ExchangeRatioX10000: ratio * 10000,
    Count: Number(rec && rec.count) || 0,
    RecieveCount: Number(rec && rec.recieveCount) || 0,
    LatestExchangeRatioX10000: ratio * 10000,
    TargetItemId: Number(row.target_item_id) || 0,
    SourceItemId: Number(row.source_item_id) || 0
  };
}

function seasonTeamsState() {
  const se = seasonState();
  if (!se.teams || typeof se.teams !== "object") se.teams = {};
  if (!se.teamApply || typeof se.teamApply !== "object") se.teamApply = {};
  if (!Number.isFinite(Number(se.nextTeamId))) se.nextTeamId = 5001;
  return se;
}

function seasonTeamSimpleObj(team) {
  const memberGuilds = (team.guildIds || []).map(function (gid) {
    const g = realGuildEntries().find(function (x) { return Number(x.guildId) === Number(gid); });
    return g ? guildEntrySimple(g) : null;
  }).filter(Boolean);
  return {
    TeamId: Number(team.teamId) || 0,
    LeaderGuildId: Number(team.leaderGuildId) || 0,
    MemberGuilds: memberGuilds,
    TeamName: team.name || "",
    TeamPower: Number(team.power) || 0,
    LeaderNickName: team.leaderName || "",
    LeaderGuildSimpleName: team.leaderGuildSimpleName || "",
    TeamFlag: { FlagId: Number(team.flagId) || 1, ColorId: Number(team.flagColor) || 0 },
    Announcement: team.announcement || "",
    LeaderRoleId: Number(team.leaderRoleId) || 0,
    DissolveStartTimeSec: Number(team.dissolveStartSec) || 0
  };
}

function chatBaseUrlFor(ctx) {
  if (process.env.ZH_CHAT_URL) return process.env.ZH_CHAT_URL;
  const host = (ctx && ctx.ws && ctx.ws._httpHost) || ("127.0.0.1:" + paths.PORT);
  return "ws://" + host + "/chat";
}

// ---- core P0/P1 protocol helpers (city HP/shield, guild aid, season team, alerts, shield tasks) ----
function slgCityHpState(st) {
  const slg = ensureSlg(st);
  const maxHp = Math.max(1000, Math.round(playerCombatScore(st) * 10));
  let cityMaxHp = Number(slg.cityMaxHp) || 0;
  let cityHp = Number(slg.cityHp);
  if (!(cityMaxHp > 0)) {
    cityMaxHp = maxHp;
    if (!(Number.isFinite(cityHp) && cityHp > 0 && cityHp <= maxHp)) {
      cityHp = maxHp;
    }
  } else if (cityMaxHp !== maxHp) {
    const ratio = Math.max(0, Math.min(1, (Number(cityHp) || 0) / cityMaxHp));
    cityMaxHp = maxHp;
    cityHp = Math.round(maxHp * ratio);
  }
  if (!Number.isFinite(cityHp)) cityHp = cityMaxHp;
  cityHp = Math.max(0, Math.min(cityMaxHp, cityHp));
  slg.cityMaxHp = cityMaxHp;
  slg.cityHp = cityHp;
  slg.hp = cityHp;
  if (!Number.isFinite(Number(slg.lastRecoverHpTs)) || Number(slg.lastRecoverHpTs) <= 0) slg.lastRecoverHpTs = Date.now();
  if (!Number.isFinite(Number(slg.protectionEnd))) slg.protectionEnd = 0;
  if (!Number.isFinite(Number(slg.burningEnd))) slg.burningEnd = 0;
  return {
    maxHp: cityMaxHp,
    hp: cityHp,
    lastRecoverHpTs: Number(slg.lastRecoverHpTs) || Date.now(),
    protectionEnd: Math.max(0, Number(slg.protectionEnd) || 0),
    burningEnd: Math.max(0, Number(slg.burningEnd) || 0)
  };
}

function gvgRoleCityInfoObj(st, targetId) {
  const slg = ensureSlg(st);
  const p = st.player || {};
  const guild = st.guild || null;
  const simple = roleSimpleStruct(st, false);
  const hp = slgCityHpState(st);
  return {
    TargetRoleId: Number(p.roleId) || Number(targetId) || 0,
    PosX: Number(slg.x) || 15,
    PosY: Number(slg.y) || 15,
    RoleCityInfo: {
      NodeType: 1,
      RoleId: Number(p.roleId) || Number(targetId) || 0,
      Name: p.name || "",
      GuildId: guild ? Number(guild.id) || 0 : 0,
      GuildName: guild ? (guild.name || "") : "",
      GuildSimpleName: guild ? (guild.simpleName || String(guild.name || "").slice(0, 2)) : "",
      SeasonTeamId: 0,
      PlayerFightPower: playerCombatScore(st),
      ProtectionEndTsMillis: hp.protectionEnd,
      Icon: "",
      Burning: !!slg.burning || hp.burningEnd > Date.now(),
      BurningEndTime: hp.burningEnd,
      Smoking: !!slg.smoking,
      SmokingEndTime: Number(slg.smokingEnd) || 0,
      GuildFlagId: Number(guild && guild.flagId) || 1,
      GuildFlagColorId: Number(guild && guild.flagColor) || 0,
      SkinId: 0,
      Size: 1,
      RoleSimple: simple,
      JulingZhenLevel: (st.radar && st.radar.level) || 1,
      RoleCityMaxHp: hp.maxHp,
      RoleCityHPLeft: hp.hp,
      LastRecoverHpTsMillis: hp.lastRecoverHpTs,
      DefendArmyCount: (world.data().assist[String(p.roleId)] || []).length
    }
  };
}

function guildHelpRewardConfig() {
  const c = config.guildConstant ? config.guildConstant() : {};
  const pairs = Array.isArray(c.help_reward) && c.help_reward.length ? c.help_reward : [[30, 20]];
  const limit = Math.max(1, Number(c.help_reward_limit) || 30);
  return { items: config.pairsToItems(pairs), limit: limit };
}

function guildHelpRewardList(s, daily, outItems) {
  const cfg = guildHelpRewardConfig();
  const rewarded = Number(daily && daily.rewardedCount) || 0;
  if (rewarded >= cfg.limit) return [];
  const granted = [];
  cfg.items.forEach(function (it) {
    addItem(s, it.ItemId, it.ItemNum);
    const entry = { ItemId: it.ItemId, ItemNum: it.ItemNum };
    granted.push(entry);
    if (Array.isArray(outItems)) outItems.push(entry);
  });
  if (daily) daily.rewardedCount = rewarded + 1;
  return granted;
}

function guildMutualAidInfo(e) {
  if (!e || typeof e !== "object") return null;
  const aidType = Number.isFinite(Number(e.AidType)) ? Number(e.AidType) : (e.HealSoldier ? 1 : (Number(e.GongFaCfgId) > 0 ? 3 : 0));
  return {
    RoleID: Number(e.RoleID) || 0,
    AidType: aidType,
    CreateTime: Number(e.CreateTime) || 0,
    HelpCount: Number(e.HelpCount) || 0,
    MaxCount: Math.max(1, Number(e.MaxCount) || 10),
    BuildingId: aidType === 0 ? (Number(e.BuildingId) || 0) : (Number(e.BuildingId) || 0),
    BuildingLevel: Number(e.Level || e.BuildingLevel) || 0,
    GongFaCfgId: Number(e.GongFaCfgId) || 0,
    GongFaLevel: Number(e.GongFaLevel) || 0,
    SpecialAidType: Number(e.SpecialAidType) || 0
  };
}

function guildMutualAidQueue(ws) {
  const out = [];
  const buildings = (ws && ws.help && ws.help.buildings) || {};
  Object.keys(buildings).forEach(function (k) {
    const info = guildMutualAidInfo(buildings[k]);
    if (info && info.RoleID > 0) out.push(info);
  });
  const heals = (ws && ws.help && ws.help.healing) || {};
  Object.keys(heals).forEach(function (k) {
    const raw = heals[k];
    if (!raw || typeof raw !== "object") return;
    const info = guildMutualAidInfo(Object.assign({}, raw, { AidType: 1 }));
    if (info && info.RoleID > 0) out.push(info);
  });
  out.sort(function (a, b) { return (Number(b.CreateTime) || 0) - (Number(a.CreateTime) || 0); });
  return out;
}

function reduceAidTargetTime(e, now, ctx) {
  if (!e || Number(e.RoleID) <= 0) return;
  const roleId = Number(e.RoleID) || 0;
  const key = findSaveKeyByRoleId(roleId);
  if (!key) return;
  const pushFrames = [];
  store.runWithSave(key, function () {
    const st = store.get();
    if (!st) return;
    const aidType = Number.isFinite(Number(e.AidType)) ? Number(e.AidType) : 0;
    const hudBefore = hudSnapshot(st);
    const oldAppIds = new Set((st.apprentices || []).map(function (a) { return Number(a && a.id) || 0; }));
    const isBuildingAid = aidType !== 1 && aidType !== 3;
    const beforeBuildings = isBuildingAid ? buildingSnapshotMap(st) : null;
    let changed = false;
    if (aidType === 3 && Number(e.GongFaCfgId) > 0) {
      const tech = ensureTechnology(st);
      const rec = tech.nodes[String(e.GongFaCfgId)];
      if (rec && Number(rec.status) === 2 && Number(rec.endTime) > now) {
        rec.endTime = Math.max(now, Number(rec.endTime) - 5 * 60 * 1000);
        changed = true;
      }
    } else if (aidType === 1) {
      if (st.hospital && typeof st.hospital === "object") {
        if (Number(st.hospital.endTime) > now) st.hospital.endTime = Math.max(now, Number(st.hospital.endTime) - 5 * 60 * 1000);
        st.hospital.aidHelpedAt = now;
        changed = true;
      }
    } else {
      const b = (st.buildings || []).find(function (x) { return Number(x.id) === Number(e.BuildingId); });
      if (b && Number(b.upgradeEnd) > now) {
        b.upgradeEnd = Math.max(now, Number(b.upgradeEnd) - 5 * 60 * 1000);
        changed = true;
      }
    }
    if (!changed) return;
    const completed = isBuildingAid ? settleExpiredBuildings(st, now) : [];
    evaluateTasks(st);
    store.save();
    if (beforeBuildings) {
      buildingChangeFrames(st, beforeBuildings, completed, true).forEach(function (f) { pushFrames.push(f); });
    }
    // Building level_up_reward can auto-convert items into owned disciples
    // (e.g. 1001 Lv1->2 grants 10028/10029): push them to the target client so
    // the top HUD disciple counter refreshes too.
    const newApps = (st.apprentices || []).filter(function (a) {
      return a && !oldAppIds.has(Number(a.id) || 0);
    });
    if (newApps.length) pushFrames.push(autoApprenticeUpdateFrame(st, newApps));
    hudDiffFrames(st, hudBefore).forEach(function (f) {
      if (!pushFrames.some(function (x) { return x.name === f.name; })) pushFrames.push(f);
    });
  });
  if (ctx && typeof ctx.pushToRole === "function" && pushFrames.length) {
    ctx.pushToRole(roleId, pushFrames);
  }
}

function seasonTeamTaskRowList() {
  const se = seasonTeamsState();
  const seasonId = Number(se.seasonId) || Number(world.data().season && world.data().season.seasonId) || 2;
  const rows = config.rawTable("season_tbseasontask") || [];
  let list = rows.filter(function (r) {
    return Number(r && r.season_id) === seasonId && Array.isArray(r.reward) && r.reward.length > 0;
  });
  if (!list.length) {
    list = rows.filter(function (r) {
      return (Number(r && r.season_id) === seasonId || Number(r && r.season_id) === 1) &&
        Array.isArray(r.reward) && r.reward.length > 0;
    });
  }
  return list;
}

function seasonTeamForRole(s) {
  const se = seasonTeamsState();
  const rid = Number(s.player && s.player.roleId) || 0;
  const gid = s.guild ? Number(s.guild.id) || 0 : 0;
  return Object.keys(se.teams).map(function (k) { return se.teams[k]; }).find(function (t) {
    if (!t || typeof t !== "object") return false;
    if (Number(t.leaderRoleId) === rid) return true;
    if (gid > 0 && Array.isArray(t.guildIds) && t.guildIds.map(Number).indexOf(gid) >= 0) return true;
    return false;
  }) || null;
}

function seasonTeamPower(team) {
  if (!team) return 0;
  const entries = realGuildEntries();
  let total = 0;
  (team.guildIds || []).forEach(function (gid) {
    const g = entries.find(function (x) { return Number(x.guildId) === Number(gid); });
    if (g) total += Number(g.combat) || 0;
  });
  if (total <= 0) total = Number(team.power) || 0;
  return total;
}

function seasonTeamTasksFor(s) {
  const se = seasonTeamsState();
  const rid = String(s.player.roleId);
  if (!se.teamTaskRewards || typeof se.teamTaskRewards !== "object") se.teamTaskRewards = {};
  const taken = Array.isArray(se.teamTaskRewards[rid]) ? se.teamTaskRewards[rid].map(Number) : [];
  const team = seasonTeamForRole(s);
  const guildCount = team ? (team.guildIds || []).length : 0;
  const teamPower = seasonTeamPower(team);
  return seasonTeamTaskRowList().map(function (r) {
    const taskId = Number(r.task_id) || Number(r.id) || 0;
    const cType = Number(r.condition_type) || 0;
    const param = Array.isArray(r.condition_param) ? r.condition_param.map(Number) : [];
    let need = 1;
    let progress = 0;
    if (cType === 301) {
      need = 1;
      progress = team ? 1 : 0;
    } else if (cType === 302) {
      need = Math.max(1, Number(param[1]) || 1);
      const kind = Number(param[0]) || 1;
      progress = kind === 3 ? Math.floor(teamPower / 10000) : guildCount;
    } else {
      need = Math.max(1, Number(param[param.length - 1]) || 1);
      progress = team ? Math.max(guildCount, Math.floor(teamPower / 10000), 1) : 0;
    }
    const status = taken.indexOf(taskId) >= 0 ? 2 : (progress >= need ? 1 : 0);
    return { TaskId: taskId, Progress: Math.min(Math.max(0, progress), need), Status: status, _row: r, _need: need };
  });
}

function seasonTeamTasksPublic(s) {
  return seasonTeamTasksFor(s).map(function (t) {
    return { TaskId: t.TaskId, Progress: t.Progress, Status: t.Status };
  });
}

function douFa3v3RevengeList(s, cfgId) {
  const c = arenaCfgState(s, cfgId);
  if (!Array.isArray(c.revengeList)) {
    const defs = arenaDefendList(s, cfgId);
    c.revengeList = defs.map(function (d) {
      return {
        RoleID: Number(d.roleId) || 0,
        AttackCount: 1,
        Info: {
          RoleSimple: {
            RoleId: Number(d.roleId) || 0,
            Name: d.name || "道友",
            Icon: "",
            CombatScore: Number(d.combat) || 1,
            ProfessionId: Number(d.professionId) || 1,
            GuildId: 0,
            GuildName: "",
            GuildSimpleName: "",
            GuildPos: 0,
            Realm: 1,
            SkinList: [],
            Sex: Number(d.sex) || 1,
            JuLingZhenLevel: 1,
            ServerId: s.player.serverId,
            LikeCount: 0,
            Age: 18,
            LastLoginTimeSec: 0,
            OrgServerId: s.player.serverId
          },
          Score: Number(d.score) || 1000,
          Rank: Number(d.rank) || 0,
          LickCnt: 0,
          MaxSoliderIdLevel: 1,
          ServerId: s.player.serverId
        }
      };
    });
    store.save();
  }
  return c.revengeList;
}

function normalizeGvgAlertEntry(rec, now) {
  if (!rec || typeof rec !== "object") return null;
  const endTs = Number(rec.EndTsMillis || rec.endTsMillis || rec.endTs) || 0;
  if (endTs > 0 && endTs < now) return null;
  function summary(x) {
    const o = x && typeof x === "object" ? x : {};
    const gname = String(o.GuildName || o.guildName || "");
    return {
      PosX: Number(o.PosX || o.posX || o.x) || 0,
      PosY: Number(o.PosY || o.posY || o.y) || 0,
      GuildId: Number(o.GuildId || o.guildId) || 0,
      GuildName: gname,
      GuildSimpleName: String(o.GuildSimpleName || o.guildSimpleName || gname.slice(0, 2)),
      RoleId: Number(o.RoleId || o.roleId) || 0,
      RoleInfo: o.RoleInfo || o.roleInfo || null,
      RegionId: Number(o.RegionId || o.regionId) || 0,
      ResId: Number(o.ResId || o.resId) || 0
    };
  }
  return {
    AlertArmyId: Number(rec.AlertArmyId || rec.alertArmyId || rec.armyId || rec.id) || 0,
    SourceSummary: summary(rec.SourceSummary || rec.sourceSummary || rec.source),
    NodeType: Number(rec.NodeType || rec.nodeType) || 1,
    TargetSummary: summary(rec.TargetSummary || rec.targetSummary || rec.target),
    ArmyType: Number(rec.ArmyType || rec.armyType) || 1,
    EndTsMillis: endTs,
    WorkType: Number(rec.WorkType || rec.workType) || 1,
    IsDelete: !!rec.IsDelete,
    IsOut: !!rec.IsOut,
    StartTs: Number(rec.StartTs || rec.startTs || rec.createTime) || now,
    RallyTypeId: Number(rec.RallyTypeId || rec.rallyTypeId) || 0,
    HappenVmid: Number(rec.HappenVmid || rec.happenVmid || rec.vwid) || 1
  };
}

function gvgAlertListsForRole(s) {
  const now = Date.now();
  const selfId = Number(s.player && s.player.roleId) || 0;
  const selfGuildId = s.guild ? Number(s.guild.id) || 0 : 0;
  const ws = world.data();
  const raw = [];
  function collect(v) {
    if (Array.isArray(v)) {
      v.forEach(function (x) { raw.push(x); });
    } else if (v && typeof v === "object") {
      Object.keys(v).forEach(function (k) {
        const item = v[k];
        if (Array.isArray(item)) item.forEach(function (x) { raw.push(x); });
        else if (item && typeof item === "object") raw.push(item);
      });
    }
  }
  collect(ws.gvg && ws.gvg.alerts);
  if (s.slg && s.slg.alerts) collect(s.slg.alerts);
  const seen = new Set();
  const deduped = [];
  raw.forEach(function (r) {
    const a = normalizeGvgAlertEntry(r, now);
    if (!a) return;
    const key = String(a.AlertArmyId || (a.StartTs + ":" + a.TargetSummary.RoleId + ":" + a.TargetSummary.PosX + ":" + a.TargetSummary.PosY));
    if (seen.has(key)) return;
    seen.add(key);
    deduped.push(a);
  });
  const selfRelate = [];
  const alliance = [];
  deduped.forEach(function (a) {
    const srcRole = Number(a.SourceSummary.RoleId) || 0;
    const tgtRole = Number(a.TargetSummary.RoleId) || 0;
    const srcGuild = Number(a.SourceSummary.GuildId) || 0;
    const tgtGuild = Number(a.TargetSummary.GuildId) || 0;
    if (srcRole === selfId || tgtRole === selfId) selfRelate.push(a);
    else if (selfGuildId > 0 && (srcGuild === selfGuildId || tgtGuild === selfGuildId)) alliance.push(a);
  });
  return { SelfRelateInfos: selfRelate, AllienceInfos: alliance };
}

function ensureGuildShieldState(s) {
  const g = s.guild ? guildState(s) : null;
  if (!g) return null;
  if (!g.guildShield || typeof g.guildShield !== "object") {
    g.guildShield = { lv: Math.max(1, Number(g.shieldLv) || 1), hp: 0, lastUpdateMs: Date.now(), taskRewarded: [] };
  }
  const sh = g.guildShield;
  const rows = config.rawTable("slg_guild_shield_tbguildshield") || [];
  const lv = Math.max(1, Math.min(rows.length || 1, Number(sh.lv) || Number(g.shieldLv) || 1));
  const row = rows.find(function (r) { return Number(r.lv) === lv; }) || rows[0] || { lv: 1, recovery_speed: 100, shield_hp: 10000, lvup_task: [] };
  const maxHp = Math.max(1, Number(row.shield_hp) || 10000);
  const recSpeed = Math.max(0, Number(row.recovery_speed) || 0);
  const now = Date.now();
  if (!Number.isFinite(Number(sh.hp)) || Number(sh.hp) <= 0) sh.hp = maxHp;
  const elapsedMin = Math.max(0, (now - (Number(sh.lastUpdateMs) || now)) / 60000);
  if (elapsedMin > 0 && recSpeed > 0 && Number(sh.hp) < maxHp) {
    sh.hp = Math.min(maxHp, Number(sh.hp) + Math.floor(elapsedMin * recSpeed));
  }
  sh.lv = lv;
  sh.maxHp = maxHp;
  sh.hp = Math.min(maxHp, Math.max(0, Number(sh.hp) || 0));
  sh.lastUpdateMs = now;
  if (!Array.isArray(sh.taskRewarded)) sh.taskRewarded = [];
  g.shieldLv = lv;
  g.shieldHp = sh.hp;
  g.shieldLastUpdateMs = now;
  return { g: g, sh: sh, row: row, rows: rows, maxHp: maxHp, recSpeed: recSpeed };
}

function guildShieldTaskStatus(s, taskId) {
  const tid = Number(taskId) || 0;
  const row = config.taskRow(tid) || {};
  const param = Array.isArray(row.parameter) ? row.parameter.map(Number) : [];
  const need = Math.max(1, Number(param[0]) || 1);
  const tType = Number(row.task_type) || 0;
  const g = s.guild ? guildState(s) : null;
  const sh = g && g.guildShield ? g.guildShield : null;
  const ctr = ensureCounters(s);
  let val = 0;
  if (tType === 21005) {
    val = Number(ctr.guildHelpCount) || 0;
  } else if (tType === 100001) {
    val = g ? Math.max(Number(g.level) || 1, (g.members || []).length) : 0;
  } else if (tType === 40003) {
    val = Math.max(Number(ctr.guildHelpCount) || 0, Number(ctr.guildDonate) || 0, g ? Number(g.totalStars) || 0 : 0);
  } else {
    const prog = taskProgressInfo(s, row);
    if (prog) val = prog.raw;
    else val = g ? 1 : 0;
  }
  let status = 0;
  if (sh && sh.taskRewarded.indexOf(tid) >= 0) status = 2;
  else if (val >= need) status = 1;
  return { TaskId: tid, TaskVal: Math.max(0, Number(val) || 0), TaskStatus: status };
}

function guildShieldTaskBeans(s) {
  const info = ensureGuildShieldState(s);
  if (!info) return [];
  const tasks = Array.isArray(info.row.lvup_task) ? info.row.lvup_task.map(Number) : [];
  return tasks.filter(function (id) { return id > 0; }).map(function (id) { return guildShieldTaskStatus(s, id); });
}

// ---- GvG 挖宝状态（slg_res_tbslgdig + s.slg.dig 持久化坐标/领奖去重） ----
function digNodeKey(vwid, nodeId) {
  return String(Number(vwid) || 0) + ":" + String(Number(nodeId) || 0);
}
function digConfigRows() {
  return rawTableSafe("slg_res_tbslgdig");
}
function digConfigById(id) {
  const cid = Number(id);
  if (!Number.isFinite(cid) || cid <= 0) return null;
  return digConfigRows().find(function (r) { return Number(r.id) === cid; }) || null;
}
function digConfigForNode(vwid, nodeId, index) {
  const rows = digConfigRows();
  if (!rows.length) return null;
  const v = Math.max(1, Math.floor(combatFiniteNum(vwid, 1))) - 1;
  let idx;
  if (Number.isFinite(Number(index))) idx = Math.max(0, Math.floor(Number(index)));
  else idx = Math.max(0, (Math.abs(Math.floor(combatFiniteNum(nodeId, 0))) % 100) - 1);
  return rows[(v + idx) % rows.length] || rows[0] || null;
}
function digRewardPairsFor(row) {
  if (!row) return [];
  const parse = function (raw) {
    const list = config.pairsToItems ? config.pairsToItems(raw || []) : [];
    return list.map(function (it) { return [it.ItemId, it.ItemNum]; });
  };
  let pairs = parse(row.dig_reward);
  if (!pairs.length) pairs = parse(row.click_reward);
  if (!pairs.length) pairs = parse(row.click_preview_reward);
  if (!pairs.length) pairs = parse(row.rewards);
  return pairs;
}
function ensureSlgDigState(s) {
  const slg = ensureSlg(s);
  if (!slg.dig || typeof slg.dig !== "object") slg.dig = { version: 1, nodes: {}, claimed: {} };
  const dig = slg.dig;
  if (!dig.version) dig.version = 1;
  if (!dig.nodes || typeof dig.nodes !== "object") dig.nodes = {};
  if (!dig.claimed || typeof dig.claimed !== "object") dig.claimed = {};
  return dig;
}
function digFindWorldNodeInGvg(gvg, vwid, nodeId) {
  if (!gvg || !gvg.digNodes) return null;
  const bucket = gvg.digNodes[String(vwid)];
  const nid = Number(nodeId) || 0;
  if (Array.isArray(bucket)) {
    return bucket.find(function (n) { return Number(n && n.nodeId) === nid; }) || null;
  }
  if (bucket && typeof bucket === "object") {
    if (bucket[String(nid)]) return bucket[String(nid)];
    const keys = Object.keys(bucket);
    for (let i = 0; i < keys.length; i++) {
      const rec = bucket[keys[i]];
      if (rec && Number(rec.nodeId) === nid) return rec;
    }
  }
  return null;
}
// 读取/初始化 world_state.gvg.digNodes，并同步持久化到 s.slg.dig（坐标+配置+领奖去重）。
function digEnsureNodesForState(s, vwid, now) {
  const slg = ensureSlg(s);
  const dig = ensureSlgDigState(s);
  const ws = world.data();
  if (!ws.gvg || typeof ws.gvg !== "object") ws.gvg = {};
  const gvg = ws.gvg;
  if (!gvg.digNodes || typeof gvg.digNodes !== "object") gvg.digNodes = {};
  if (!gvg.digs || typeof gvg.digs !== "object") gvg.digs = {};
  const ts = Number(now) || Date.now();
  const vkey = String(vwid);
  let bucket = gvg.digNodes[vkey];
  let changed = false;
  if (!Array.isArray(bucket)) {
    if (bucket && typeof bucket === "object") {
      const arr = Object.keys(bucket).map(function (k) { return bucket[k]; }).filter(Boolean);
      gvg.digNodes[vkey] = arr;
      bucket = arr;
      changed = true;
    } else {
      gvg.digNodes[vkey] = [];
      bucket = gvg.digNodes[vkey];
      changed = true;
    }
  }
  if (!bucket.length) {
    Object.keys(dig.nodes).forEach(function (k) {
      const rec = dig.nodes[k];
      if (!rec || Number(rec.vwid) !== Number(vwid)) return;
      bucket.push({
        nodeId: Number(rec.nodeId) || 0,
        x: Number(rec.x) || 0,
        y: Number(rec.y) || 0,
        cfgId: Number(rec.cfgId) || 0,
        status: Number(rec.status) || 0,
        ownerRoleId: Number(rec.ownerRoleId) || 0,
        seededAt: Number(rec.seededAt) || ts
      });
      changed = true;
    });
    bucket.sort(function (a, b) { return Number(a.nodeId) - Number(b.nodeId); });
  }
  if (!bucket.length) {
    const cx = Math.round(combatFiniteNum(slg.homeX != null ? slg.homeX : slg.x, 15)) + 3;
    const cy = Math.round(combatFiniteNum(slg.homeY != null ? slg.homeY : slg.y, 15)) + 3;
    for (let i = 1; i <= 3; i++) {
      const nid = Number(vwid) * 100 + i;
      const cfg = digConfigForNode(vwid, nid, i - 1);
      bucket.push({
        nodeId: nid,
        x: cx + i,
        y: cy - i,
        cfgId: cfg ? Number(cfg.id) : 0,
        status: 0,
        ownerRoleId: 0,
        seededAt: ts
      });
    }
    changed = true;
  }
  bucket.forEach(function (n, idx) {
    if (!n || typeof n !== "object") return;
    if (!(Number(n.nodeId) > 0)) {
      n.nodeId = Number(vwid) * 100 + idx + 1;
      changed = true;
    }
    if (!Number.isFinite(Number(n.x)) || !Number.isFinite(Number(n.y)) || Number(n.x) <= 0 || Number(n.y) <= 0) {
      const cx = Math.round(combatFiniteNum(slg.homeX != null ? slg.homeX : slg.x, 15)) + 3;
      const cy = Math.round(combatFiniteNum(slg.homeY != null ? slg.homeY : slg.y, 15)) + 3;
      n.x = cx + idx + 1;
      n.y = cy - (idx + 1);
      changed = true;
    }
    let cfgId = Number(n.cfgId) || 0;
    if (!(cfgId > 0) || !digConfigById(cfgId)) {
      const cfg = digConfigForNode(vwid, n.nodeId, idx);
      cfgId = cfg ? Number(cfg.id) : 0;
      if (Number(n.cfgId) !== cfgId) { n.cfgId = cfgId; changed = true; }
    }
    const key = digNodeKey(vwid, n.nodeId);
    const prev = dig.nodes[key];
    const x = Number(n.x);
    const y = Number(n.y);
    if (!prev || Number(prev.cfgId) !== cfgId || Number(prev.x) !== x || Number(prev.y) !== y ||
        Number(prev.status) !== (Number(n.status) || 0) || Number(prev.ownerRoleId) !== (Number(n.ownerRoleId) || 0)) {
      dig.nodes[key] = {
        vwid: Number(vwid) || 1,
        nodeId: Number(n.nodeId) || 0,
        cfgId: cfgId,
        x: x,
        y: y,
        status: Number(n.status) || 0,
        ownerRoleId: Number(n.ownerRoleId) || 0,
        seededAt: Number(prev && prev.seededAt) || Number(n.seededAt) || ts
      };
      changed = true;
    }
  });
  if (changed) world.save();
  return { ws: ws, gvg: gvg, bucket: bucket, dig: dig, changed: changed };
}

function ensureChatStructure(s) {
  if (!s.chat || typeof s.chat !== "object") s.chat = { messages: [], nextId: 1, ready: false, readyAt: 0 };
  if (!Array.isArray(s.chat.messages)) s.chat.messages = [];
  if (!Number.isFinite(Number(s.chat.nextId)) || Number(s.chat.nextId) < 1) s.chat.nextId = 1;
  return s.chat;
}

const explicit = {
  CSServerListLS: function (ctx, body) {
    const session = getSession(ctx);
    const b = body || {};
    const token = String(b.Token || "");
    const bodyUserId = Number(b.UserId) || 0;
    const verified = token ? accounts.verifyToken(token) : null;
    if (!verified || Number(verified.userId) !== bodyUserId) {
      if (session) {
        session.authed = false;
        session.userId = 0;
        session.username = "";
        session.nickname = "";
        session.token = "";
        clearSessionSaveBinding(session);
      }
      return [{ name: "SCLogoff", obj: { Reason: 8 }, closeAfter: true }];
    }
    if (session) {
      if (Number(session.userId) !== Number(verified.userId)) {
        clearSessionSaveBinding(session);
        session.shopInfoPushes = 0;
      }
      session.authed = true;
      session.userId = verified.userId;
      session.username = verified.username;
      session.nickname = verified.nickname;
      session.token = token;
    }
    const roles = store.listUserRoles(verified.userId);
    const lastServerId = roles.length ? Number(roles[0].ServerId) : 0;
    const now = Date.now();
    return [{
      name: "SCServerListResp",
      obj: {
        LastServerID: lastServerId,
        UserId: verified.userId,
        RoleList: roles,
        ServerTS: now,
        Nonce: NONCE,
        Servers: [
          serverInfoById(1, serverOpenTimeForUser(verified.userId, 1)),
          serverInfoById(2, serverOpenTimeForUser(verified.userId, 2))
        ],
        SuggestServerID: 1,
        ServerMaintain: 0,
        ConfigDetailStr: "",
        FeatureSetting: [],
        ChatAppId: 1,
        ChatBaseUrl: chatBaseUrlFor(ctx),
        ChatSign: "",
        PersonalInfos: {},
        ABTest: {}
      }
    }];
  },

  CSGetServerList: function (ctx, body) {
    const session = getSession(ctx);
    if (!session || !session.authed || !session.userId) {
      return [{ name: "SCLogoff", obj: { Reason: 8 }, closeAfter: true }];
    }
    const roles = store.listUserRoles(session.userId);
    const now = Date.now();
    return [{
      name: "SCGetServerList",
      obj: {
        RoleList: roles,
        ServerTS: now,
        Servers: [
          serverInfoById(1, serverOpenTimeForUser(session.userId, 1)),
          serverInfoById(2, serverOpenTimeForUser(session.userId, 2))
        ]
      }
    }];
  },

  CSLogin: function (ctx, body) {
    const session = getSession(ctx);
    const b = body || {};
    if (!session || !session.authed || !session.userId) {
      return [{ name: "SCLogoff", obj: { Reason: 8 }, closeAfter: true }];
    }
    if (Number(b.UserId) !== Number(session.userId)) {
      return [{ name: "SCLogoff", obj: { Reason: 8 }, closeAfter: true }];
    }
    let serverId = Number(b.ServerId) || 0;
    if (serverId <= 0) serverId = 1;
    if (serverId !== 1 && serverId !== 2) {
      return [{ name: "SCLogoff", obj: { Reason: 8 }, closeAfter: true }];
    }
    const userId = Number(session.userId);
    const saveKey = "u_" + userId + "_s_" + serverId;
    if (typeof ctx.kickUserSessions === "function") {
      ctx.kickUserSessions(userId, ctx.ws || null, 2); // RoleReplace
    }
    return store.runWithSave(saveKey, function () {
      const isNew = !store.hasSave(saveKey);
      let state;
      if (isNew) {
        const roleId = store.allocateRoleId();
        state = store.loadSave(saveKey, {
          userId: userId,
          serverId: serverId,
          roleId: roleId,
          name: session.nickname || undefined
        });
      } else {
        state = store.loadSave(saveKey, { userId: userId, serverId: serverId });
      }
      seedMissingInitialBuildings(state, Date.now());
      syncPlayerGuild(state);
      const p = state.player;
      const reLoginToken = crypto.randomBytes(32).toString("hex");
      const chatToken = crypto.randomBytes(16).toString("hex");
      chat.registerChatToken(chatToken, { userId: userId, roleId: p.roleId, serverId: serverId, appId: 1 });
      session.serverId = serverId;
      session.roleId = p.roleId;
      session.saveKey = saveKey;
      session.reLoginToken = reLoginToken;
      session.shopInfoPushes = 0;
      accounts.setReLoginToken(p.roleId, {
        userId: userId,
        serverId: serverId,
        saveKey: saveKey,
        reLoginToken: reLoginToken,
        token: session.token || ""
      });
      store.touchLogin();
      if (ensureDailyMail(state, Date.now())) store.save();
      if (autoConvertPendingItems(state)) store.save();
      // 旧存档自愈：已购买第二/第三建造队列礼包或背包已有队列特权道具，
      // 但尚未激活对应特权卡的，登录时补齐并持久化，避免刷新后仍显示未解锁。
      if (buildQueue.selfHealQueuePrivileges(state, config, Date.now())) store.save();
      // Official 1001 (聚灵阵) 0→1 building reward: 林铁玄(矿徒) + 百灵(樵夫).
      // The starter base exists from creation, so this reward was never issued.
      if (!state.initialBuildRewardGranted && buildingLevel(state, 1001) >= 1) {
        addItem(state, 11106, 1);
        addItem(state, 11108, 1);
        state.initialBuildRewardGranted = true;
        store.save();
      }
      if (repairApprentices(state)) store.save();
      syncAllBuildingModules(state);
      const completedOnLogin = settleExpiredBuildings(state, Date.now());
      syncRecruitCandidates(state, Date.now());
      ensurePrestige(state);
      ensurePrestigeTasks(state);
      store.save();
      const loginTaskChanges = evaluateTasks(state);
      store.save();
      const now = Date.now();
      const dailyRewardIds = (state.tasks || []).filter(function (t) {
        return Number(t.status) === 2 && DAILY_TASK_IDS.indexOf(Number(t.taskId)) >= 0;
      }).map(function (t) { return Number(t.taskId); });
      const chapterReceivedNow = !!(state.chapterReceived && state.chapterReceived[String(state.chapterId || 101)]);
      const guidePointDone = state.kvStorage && state.kvStorage["GuidePoint_0"] ? String(state.kvStorage["GuidePoint_0"].value) : "";
      const freshTutorial = !store.sandboxMode() && (guidePointDone !== "1" || buildingLevel(state, 1001) < 5);
      return [
        {
          name: "SCLoginResp",
          obj: {
            RoleId: p.roleId,
            LastLoginTime: state.lastLogin || now,
            ReLoginToken: reLoginToken,
            CreateTime: p.createTime || now,
            Role: roleInfo(p, state),
            ServerCreateTime: state.createdAt || now,
            ServerId: serverId,
            NeedCalcLatency: false,
            ChatToken: chatToken,
            ABTest: {},
            PayLevel: 0,
            NeedHotspot: false,
            SeasonCreateTimeSec: Math.floor((state.createdAt || now) / 1000),
            LastOfflineTime: p.lastOffline || now
          }
        },
        {
          name: "SCKVStrongeListResp",
          obj: { RoleId: p.roleId, KVs: kvStorageList(state) }
        },
        // 客户端 PropProtocol 只靠服务端推送 SCPropInfo 建属性表（没有 CS 请求）。
        { name: "SCPropInfo", obj: { Props: rolePropsObj(state) } },
        // 登录即下发仙门归属，避免打开仙门时 GuildData.mGuildId 仍为 0。
        { name: "SCPlayerSelfGuildInfosResp", obj: selfGuildInfoObj(state) },
        { name: "SCBuildingInfoV2", obj: buildingInfoObj(state) },
        ...settleBuildingRefreshFrames(state, completedOnLogin, false),
        { name: "SCItemListResp", obj: { RoleId: p.roleId, ItemList: itemListObj(state) } },
        {
          name: "SCTaskListResp",
          obj: {
            RoleId: p.roleId,
            Tasks: taskListObj(state),
            CurChapterId: state.chapterId || 101,
            CurChapterReceived: chapterReceivedNow,
            DailyRewardIds: dailyRewardIds
          }
        },
        ...(loginTaskChanges.length ? [{ name: "SCTaskChangedNotifyResp", obj: { RoleId: p.roleId, Tasks: loginTaskChanges } }] : []),
        { name: "SCMailListResp", obj: { RoleId: p.roleId, Mails: mailListObj(state) } },
        { name: "SCMailNxNotify", obj: mailNxNotifyObj(state) },
        { name: "SCShopInfo", obj: { Infos: shopInfosObj(state) } },
        worldInfoNtf(state),
        { name: "SCNotifyAllActivityInfo", obj: { Infos: freshTutorial ? [] : activityInfosObj(state, 0) } },
        { name: "SCNotifyCommonEventResp", obj: { EventStatus: commonEventStatusList(state) } },
        { name: "SCArtifactQuery", obj: { Artifacts: artifactListObj(state) } },
        { name: "SCTechnologyListResp", obj: { RoleId: p.roleId, TechnologyNodeList: technologyNodeListObj(state), TechnologyStageList: [] } },
        { name: "SCApprenticeInfo", obj: apprenticeInfoObj(state) },
        { name: "SCRoleShenTongInfo", obj: shenTongInfoObj(state) },
        { name: "SCPrestigeQueryInfoResp", obj: prestigeQueryObj(state) },
        jingJieNotifyFrame(state),
        // Free rename count: chat's first-open flow prompts SettingNickPop
        // whenever this is 0 (SCChangeRoleNameCountNotify is the only setter).
        { name: "SCChangeRoleNameCountNotify", obj: { Count: 1 } },
        { name: "SCRechargeCounter", obj: rechargeCounterObj(state) },
        { name: "SCGetFirstRechargeStatus", obj: { FirstRecharge: firstRechargeStatusList(state) } },
        { name: "SCPrivilegeCardInfoNotify", obj: social.privilegeNotify(state, "") },
        { name: "SCCounterInfo", obj: vip.counterInfoObj(state, now) },
        ...(cross && typeof cross.transferMainInfo === "function" ? [{ name: "SCSeasonServerTransferMainInfoResp", obj: cross.transferMainInfo(state) }] : []),
        ...collectModuleLoginPushes(state, ctx, [
          hospitalNotifyFrame(state),
          soldierUpgradeNotifyObj(state),
          battleStageInfoFrame(state)
        ]),
        // Compute AFTER every login push hook ran (some hooks lazily initialise
        // containers such as fabao/skinData that contribute to combat power).
        { name: "SCRoleCombatResp", obj: { CombatDic: roleCombatMap(state) } },
        { name: "SCLoginComplete", obj: {} }
      ];
    });
  },

  CSReLogin: function (ctx, body) {
    const session = getSession(ctx);
    const b = body || {};
    const roleId = Number(b.RoleId) || 0;
    const token = String(b.ReLoginToken || "");
    const rec = roleId > 0 && token ? accounts.verifyReLoginToken(roleId, token) : null;
    if (!rec) {
      if (session) { session.authed = false; clearSessionSaveBinding(session); }
      return [{ name: "SCLogoff", obj: { Reason: 7 }, closeAfter: true }];
    }
    const user = accounts.getUserById(rec.userId);
    if (!user) {
      if (session) { session.authed = false; clearSessionSaveBinding(session); }
      return [{ name: "SCLogoff", obj: { Reason: 7 }, closeAfter: true }];
    }
    const reSaveKey = rec.saveKey || ("u_" + rec.userId + "_s_" + (Number(rec.serverId) || 1));
    if (!store.hasSave(reSaveKey)) {
      if (session) { session.authed = false; clearSessionSaveBinding(session); }
      return [{ name: "SCLogoff", obj: { Reason: 7 }, closeAfter: true }];
    }
    if (typeof ctx.kickUserSessions === "function") {
      ctx.kickUserSessions(rec.userId, ctx.ws || null, 2); // RoleReplace
    }
    const newToken = crypto.randomBytes(32).toString("hex");
    accounts.setReLoginToken(roleId, {
      userId: rec.userId,
      serverId: rec.serverId,
      saveKey: rec.saveKey,
      reLoginToken: newToken,
      token: rec.token || ""
    });
    if (session) {
      session.authed = true;
      session.userId = user.userId;
      session.username = user.username;
      session.nickname = user.nickname;
      session.token = rec.token || session.token || "";
      session.serverId = Number(rec.serverId) || 1;
      session.roleId = roleId;
      session.saveKey = rec.saveKey || ("u_" + rec.userId + "_s_" + (Number(rec.serverId) || 1));
      session.reLoginToken = newToken;
      session.shopInfoPushes = 0;
    }
    const saveKey = session && session.saveKey;
    let reState = null;
    let rePushes = [];
    let reCompletedBuildings = [];
    if (saveKey && store.hasSave(saveKey)) {
      store.runWithSave(saveKey, function () {
        const s = store.get();
        if (s) {
          s.lastLogin = Date.now();
          if (s.player && !s.player.lastOffline) s.player.lastOffline = s.lastLogin;
          repairApprentices(s);
          buildQueue.selfHealQueuePrivileges(s, config, s.lastLogin);
          reCompletedBuildings = settleExpiredBuildings(s, s.lastLogin);
          syncRecruitCandidates(s, s.lastLogin);
          reState = s;
          // loginPushes 内部可能读取 store.get()（仙门/跨服/社交模块），必须在
          // 当前存档上下文内收集，避免重连时出现 null 状态与静默丢帧。
          rePushes = collectModuleLoginPushes(reState, ctx, [
            hospitalNotifyFrame(reState),
            soldierUpgradeNotifyObj(reState),
            { name: "SCPrestigeQueryInfoResp", obj: prestigeQueryObj(reState) },
            battleStageInfoFrame(reState)
          ]);
          store.save();
        }
      });
    }
    const reOut = [
      {
        name: "SCReLoginResp",
        obj: {
          ReLoginToken: newToken,
          Nonce: NONCE,
          RoleId: roleId,
          ServerId: Number(rec.serverId) || 1
        }
      },
      { name: "SCChangeRoleNameCountNotify", obj: { Count: 1 } }
    ];
    if (reState) {
      // 重连同样补齐属性与特权卡状态，避免旧会话仍保留解锁前的 building_queue。
      reOut.push({ name: "SCPropInfo", obj: { Props: rolePropsObj(reState) } });
      reOut.push({ name: "SCPrivilegeCardInfoNotify", obj: social.privilegeNotify(reState, "") });
      reOut.push({ name: "SCItemListResp", obj: { RoleId: reState.player.roleId, ItemList: itemListObj(reState) } });
      reOut.push({ name: "SCBuildingInfoV2", obj: buildingInfoObj(reState) });
      settleBuildingRefreshFrames(reState, reCompletedBuildings, false).forEach(function (f) { reOut.push(f); });
      reOut.push({ name: "SCApprenticeInfo", obj: apprenticeInfoObj(reState) });
      reOut.push({ name: "SCRoleCombatResp", obj: { CombatDic: roleCombatMap(reState) } });
      reOut.push(jingJieNotifyFrame(reState));
      rePushes.forEach(function (f) {
        if (!reOut.some(function (x) { return x.name === f.name; })) reOut.push(f);
      });
    }
    return reOut;
  },

  CSPrestigeQueryInfoReq: function (ctx, body) {
    const s = store.get();
    ensurePrestige(s);
    ensurePeakBuildings(s, Date.now());
    ensurePrestigeTasks(s);
    const changed = evaluateTasks(s);
    store.save();
    const out = [{ name: "SCPrestigeQueryInfoResp", obj: prestigeQueryObj(s) }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSPrestigeSetPeakFairyReq: function (ctx, body) {
    const s = store.get();
    const p = ensurePrestige(s);
    const peakId = Number(body && body.PeakId) || 0;
    const fairyId = Number(body && body.FairyId) || 0;
    const fail = function () {
      return [{ name: "SCPrestigeSetPeakFairyResp", obj: { Peaks: prestigePeaksObj(s, p) } }];
    };
    const rows = config.rawTable("mountain_lord_tbmountainlord") || [];
    const row = rows.find(function (r) { return Number(r.id) === peakId; });
    if (!row) return fail();
    ensurePeakBuildings(s, Date.now());
    const buildingId = Number(row.building_id) || 0;
    const b = buildingId > 0 ? buildingRow(s, buildingId) : null;
    const sys = buildingId > 0 ? config.buildingSystem(buildingId) : null;
    if (!b || (Number(b.level) || 0) <= 0) return fail();
    if (sys && !unlockConditionMetForState(s, Number(sys.unlock_id) || 0)) return fail();
    if (fairyId > 0) {
      const owned = (s.fairies || []).some(function (f) { return Number(f.cfgId) === fairyId; });
      if (!owned) return fail();
    }
    if (!p.peaks || typeof p.peaks !== "object" || Array.isArray(p.peaks)) p.peaks = {};
    if (fairyId > 0) {
      Object.keys(p.peaks).forEach(function (k) {
        if (Number(p.peaks[k]) === fairyId) p.peaks[k] = 0;
      });
    }
    p.peaks[String(peakId)] = fairyId;
    evaluateTasks(s);
    store.save();
    const out = [
      { name: "SCPrestigeSetPeakFairyResp", obj: { Peaks: prestigePeaksObj(s, p) } },
      { name: "SCPrestigeQueryInfoResp", obj: prestigeQueryObj(s) }
    ];
    return out;
  },

  CSPrestigeClaimTaskRewardReq: function (ctx, body) {
    const s = store.get();
    const p = ensurePrestige(s);
    ensurePrestigeTasks(s);
    const grp = prestigeGroupRow(p.taskGroupId);
    const groupIds = grp && Array.isArray(grp.task_id) ? grp.task_id.map(Number) : [];
    const requested = Array.isArray(body && body.TaskIds) ? body.TaskIds.map(Number) : [];
    const claimed = [];
    let deltaValue = 0;
    requested.forEach(function (tid) {
      if (groupIds.indexOf(tid) < 0) return;
      const t = (s.tasks || []).find(function (x) { return Number(x.taskId) === tid; });
      if (!t || Number(t.status) !== 1) return;
      const row = config.taskRow(tid);
      if (!row) return;
      config.pairsToItems(row.reward || []).forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        if (Number(it.ItemId) === 173) deltaValue += Number(it.ItemNum) || 0;
      });
      t.status = 2;
      t.progress = Math.max(Number(t.progress) || 1, 1);
      claimed.push(tid);
    });
    let groupAdvanced = false;
    if (claimed.length && groupIds.length && groupIds.every(function (id) {
      const t = (s.tasks || []).find(function (x) { return Number(x.taskId) === id; });
      return t && Number(t.status) >= 2;
    })) {
      const nextId = Number(grp.next_id) || 0;
      if (nextId > 0 && nextId !== Number(p.taskGroupId)) {
        p.taskGroupId = nextId;
        groupAdvanced = true;
        ensurePrestigeTasks(s);
      }
    }
    const changedBefore = claimed.map(function (id) {
      const t = (s.tasks || []).find(function (x) { return Number(x.taskId) === id; });
      return t ? { TaskId: Number(t.taskId), Progress: Number(t.progress) || 1, Status: 2, CreateTime: Number(t.createTime) || Date.now(), ExpiredTime: 0 } : null;
    }).filter(Boolean);
    const evaluated = evaluateTasks(s);
    const merged = new Map();
    changedBefore.concat(evaluated).forEach(function (x) { merged.set(Number(x.TaskId), x); });
    const changed = Array.from(merged.values());
    store.save();
    const out = [
      { name: "SCPrestigeClaimTaskRewardResp", obj: { CurTaskGroupId: Number(p.taskGroupId), TaskIds: claimed, DeltaValue: deltaValue } },
      { name: "SCPrestigeValueNotify", obj: { Value: Number(p.value) || 0 } },
      { name: "SCPrestigeQueryInfoResp", obj: prestigeQueryObj(s) }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    out.push({
      name: "SCTaskListResp",
      obj: {
        RoleId: s.player.roleId,
        Tasks: taskListObj(s),
        CurChapterId: s.chapterId || 101,
        CurChapterReceived: !!(s.chapterReceived && s.chapterReceived[String(s.chapterId || 101)]),
        DailyRewardIds: (s.tasks || []).filter(function (t) {
          return Number(t.status) === 2 && DAILY_TASK_IDS.indexOf(Number(t.taskId)) >= 0;
        }).map(function (t) { return Number(t.taskId); })
      }
    });
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    if (groupAdvanced && typeof ctx.log === "function") ctx.log("prestige group -> " + p.taskGroupId);
    return out;
  },

  CSPrestigeClaimBoxRewardReq: function (ctx, body) {
    const s = store.get();
    const p = ensurePrestige(s);
    const now = Date.now();
    const rewards = [];
    if (Number(p.boxRewardTime) > 0 && now >= Number(p.boxRewardTime)) {
      const row = prestigeCurrentRow(s);
      const rewardId = Number(row && row.traveler_gift) || 0;
      const items = rewardId > 0 ? config.rewardItems(rewardId) : [];
      items.forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        rewards.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
      });
      const c = config.constant ? config.constant() : {};
      const gaps = Array.isArray(c.traveler_gift_gap_time) ? c.traveler_gift_gap_time : [];
      const idx = Math.max(0, Math.min(gaps.length - 1, Number(p.boxClaimCount) || 0));
      const gapMin = Number(gaps[idx]) || 30;
      p.boxClaimCount = (Number(p.boxClaimCount) || 0) + 1;
      p.boxRewardTime = now + Math.max(60 * 1000, gapMin * 60 * 1000);
      store.save();
    } else {
      store.save();
    }
    const out = [
      { name: "SCPrestigeClaimBoxRewardResp", obj: { Reward: rewards, NextBoxRewardTime: Number(p.boxRewardTime) || 0 } },
      { name: "SCPrestigeQueryInfoResp", obj: prestigeQueryObj(s) }
    ];
    if (rewards.length) out.push(itemListPush(s));
    return out;
  },

  CSPrestigeActivateEventReq: function (ctx, body) {
    const s = store.get();
    const p = ensurePrestige(s);
    if (!s.prestige.events || typeof s.prestige.events !== "object") s.prestige.events = {};
    const now = Date.now();
    const eventId = Number(body && body.EventId) || 0;
    const rows = config.rawTable("law_tblawconfig") || [];
    const row = rows.find(function (r) { return Number(r && r.id) === eventId; }) || null;
    let ev = p.events[String(eventId)] || null;
    let changed = false;
    const rewards = [];
    if (eventId > 0 && row) {
      const active = !!(ev && Number(ev.endTime) > now);
      const cooling = !!(ev && !active && Number(ev.cdEndTime) > now);
      const prestigeNeed = Number(row.prestige_require) || 0;
      const curRow = prestigeCurrentRow(s);
      const curLevel = Number(curRow && curRow.level) || 0;
      const prestigeOk = prestigeNeed <= 0 || Number(p.value) >= prestigeNeed || curLevel >= prestigeNeed;
      const levelNeed = Number(row.level_require) || 0;
      const levelOk = levelNeed <= 0 || buildingLevel(s, 1001) >= levelNeed;
      if (!active && !cooling && prestigeOk && levelOk) {
        const costItems = config.pairsToItems(row.cost_item || []);
        const costPrestige = Math.max(0, Number(row.cost_prestige) || 0);
        let canPay = Number(p.value) >= costPrestige;
        for (let i = 0; canPay && i < costItems.length; i++) {
          if ((Number(s.items[String(costItems[i].ItemId)]) || 0) < costItems[i].ItemNum) canPay = false;
        }
        if (canPay) {
          if (costPrestige > 0) {
            p.value = Math.max(0, Number(p.value) - costPrestige);
            p.maxValue = Math.max(Number(p.maxValue) || 0, Number(p.value) || 0);
          }
          costItems.forEach(function (it) { consumeItems(s, it.ItemId, it.ItemNum); });
          const stayMs = Math.max(1, Number(row.stay_time) || 60) * 60 * 1000;
          const cdMs = Math.max(0, Number(row.cd_time) || 0) * 60 * 1000;
          const endTime = now + stayMs;
          const cdEndTime = endTime + cdMs;
          ev = { eventId: eventId, endTime: endTime, cdEndTime: cdEndTime, activatedAt: now };
          p.events[String(eventId)] = ev;
          changed = true;
        }
      }
    }
    if (changed) store.save();
    const evObj = ev ? {
      EventId: Number(ev.eventId) || eventId,
      EndTime: Number(ev.endTime) || 0,
      CdEndTime: Number(ev.cdEndTime) || 0
    } : { EventId: eventId, EndTime: 0, CdEndTime: 0 };
    const out = [{ name: "SCPrestigeActivateEventResp", obj: { Events: evObj, Rewards: rewards } }];
    if (changed) {
      out.push({ name: "SCPrestigeQueryInfoResp", obj: prestigeQueryObj(s) });
      if (rewards.length) out.push(itemListPush(s));
    }
    return out;
  },

  CSTrainSolidersReq: function (ctx, body) {
    const s = store.get();
    const bid = Number(body && body.BuildingId) || 0;
    const itemId = Number(body && body.ItemId) || 0;
    const count = Math.max(0, Math.floor(Number(body && body.ItemCount) || 0));
    const b = buildingRow(s, bid);
    const cfg = soldierCfgById(itemId);
    if (!b || !cfg || count <= 0 || count > 10000 || !soldierUnlockedAtBuilding(b, itemId)) {
      return [{ name: "SCTrainSoliderResp", obj: { BuildingId: bid } }];
    }
    if (!s.soldierTrain || typeof s.soldierTrain !== "object") s.soldierTrain = {};
    const cur = s.soldierTrain[String(bid)];
    if (cur && Number(cur.endTime) > Date.now()) {
      return [
        { name: "SCTrainSoliderResp", obj: { BuildingId: bid } },
        soldierTrainNotifyObj(s, bid)
      ];
    }
    const cost = config.pairsToItems(cfg.produce_cost || []).map(function (it) {
      return { ItemId: it.ItemId, ItemNum: Math.max(1, Math.round(Number(it.ItemNum) * count)) };
    });
    for (let i = 0; i < cost.length; i++) {
      if ((Number(s.items[String(cost[i].ItemId)]) || 0) < cost[i].ItemNum) {
        return [
          { name: "SCTrainSoliderResp", obj: { BuildingId: bid } },
          { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
        ];
      }
    }
    cost.forEach(function (it) {
      s.items[String(it.ItemId)] = (Number(s.items[String(it.ItemId)]) || 0) - it.ItemNum;
      if (s.items[String(it.ItemId)] <= 0) delete s.items[String(it.ItemId)];
      progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
    });
    const now = Date.now();
    const perMs = Math.max(1000, Number(cfg.produce_cost_time) || 40000);
    const rec = {
      buildingId: bid,
      itemId: itemId,
      itemCount: count,
      beginTime: now,
      endTime: now + perMs * count
    };
    s.soldierTrain[String(bid)] = rec;
    store.save();
    return [
      { name: "SCTrainSoliderResp", obj: { BuildingId: bid } },
      soldierTrainNotifyObj(s, bid),
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSSpeedUpTrainSolidersReq: function (ctx, body) {
    const s = store.get();
    const bid = Number(body && body.BuildingId) || 0;
    const rec = s.soldierTrain ? s.soldierTrain[String(bid)] : null;
    const out = [{ name: "SCSpeedUpTrainSolidersResp", obj: { BuildingId: bid, LeftItems: [] } }];
    let taskChanged = [];
    if (!rec) return out;
    const now = Date.now();
    const left = Math.max(0, Number(rec.endTime) - now);
    const useLingyu = !!(body && body.Lingyu);
    if (left > 0) {
      const price = lingyuPriceForMs(left);
      if (useLingyu) {
        if ((Number(s.items["2"]) || 0) < price) {
          return out.concat([{ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }]);
        }
        if (price > 0) {
          s.items["2"] = (Number(s.items["2"]) || 0) - price;
          if (s.items["2"] <= 0) delete s.items["2"];
          progressTrack.trackItemSpent(s, 2, price);
        }
        rec.endTime = now;
      } else {
        const costItems = Array.isArray(body && body.CostItems) ? body.CostItems : [];
        let speedMs = 0;
        const agg = {};
        costItems.forEach(function (it) {
          const iid = Number(it.ItemId) || 0;
          agg[iid] = (agg[iid] || 0) + (Number(it.Count) || 0);
        });
        let ok = Object.keys(agg).length > 0;
        Object.keys(agg).forEach(function (k) {
          const per = speedupItemDurationMs(Number(k));
          if (!(per > 0) || (Number(s.items[k]) || 0) < agg[k]) ok = false;
          else speedMs += per * agg[k];
        });
        if (!ok) return out;
        Object.keys(agg).forEach(function (k) {
          s.items[k] = (Number(s.items[k]) || 0) - agg[k];
          if (s.items[k] <= 0) delete s.items[k];
          progressTrack.trackItemSpent(s, k, agg[k]);
        });
        progressTrack.trackSpeedUpMs(s, speedMs);
        rec.endTime = Math.max(now, Number(rec.endTime) - speedMs);
      }
      store.save();
      taskChanged = evaluateTasks(s);
      if (taskChanged.length) store.save();
    }
    out.push(soldierTrainNotifyObj(s, bid));
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    const push = taskChangedPush(s, taskChanged);
    if (push) out.push(push);
    return out;
  },

  CSCollectSolidersReq: function (ctx, body) {
    const s = store.get();
    const bid = Number(body && body.BuildingId) || 0;
    const rec = s.soldierTrain ? s.soldierTrain[String(bid)] : null;
    const now = Date.now();
    if (!rec) {
      return [
        { name: "SCCollectSolidersResp", obj: { BuildingId: bid, Items: [] } },
        soldierTrainNotifyObj(s, bid)
      ];
    }
    if (Number(rec.endTime) > now) {
      return [
        { name: "SCCollectSolidersResp", obj: { BuildingId: bid, Items: [] } },
        soldierTrainNotifyObj(s, bid)
      ];
    }
    const itemId = Number(rec.itemId) || 0;
    const count = Number(rec.itemCount) || 0;
    const grantId = Number(rec.destItemId) || itemId;
    if (grantId > 0 && count > 0) addItem(s, grantId, count);
    if (!s.soldiersTrained || typeof s.soldiersTrained !== "object") s.soldiersTrained = {};
    if (grantId > 0 && count > 0) {
      s.soldiersTrained[String(grantId)] = (Number(s.soldiersTrained[String(grantId)]) || 0) + count;
      bumpCounter(s, "soldiers", count);
    }
    delete s.soldierTrain[String(bid)];
    const changed = evaluateTasks(s);
    store.save();
    const out = [
      { name: "SCCollectSolidersResp", obj: { BuildingId: bid, Items: grantId > 0 ? [{ ItemId: grantId, Count: count }] : [] } },
      soldierTrainNotifyObj(s, bid),
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSUpgradeSolidersReqV3: function (ctx, body) {
    const s = store.get();
    const bid = Number(body && body.BuildingId) || 0;
    const itemId = Number(body && body.ItemID) || 0;
    const count = Math.max(0, Math.floor(Number(body && body.ItemCount) || 0));
    const now = Date.now();
    const b = buildingRow(s, bid);
    const cfg = soldierCfgById(itemId);
    const destId = nextSoldierCfgId(itemId);
    const destCfg = destId > 0 ? soldierCfgById(destId) : null;
    const fail = function () {
      return [
        { name: "SCUpgradeSolidersRespV3", obj: { BuildingId: bid } },
        soldierTrainNotifyObj(s, bid)
      ];
    };
    if (!b || !cfg || !(destId > 0) || !(count > 0) || count > 10000) return fail();
    if (!s.soldierTrain || typeof s.soldierTrain !== "object") s.soldierTrain = {};
    const cur = s.soldierTrain[String(bid)];
    if (cur && Number(cur.endTime) > now) return fail();
    if (cur && Number(cur.endTime) <= now) return fail();
    if (!soldierUnlockedAtBuilding(b, itemId) || trainedSoldierCount(s, itemId) < count) return fail();
    const rawCost = Array.isArray(cfg.promote_cost) ? cfg.promote_cost : [];
    const cost = config.pairsToItems(rawCost).map(function (it) {
      return { ItemId: it.ItemId, ItemNum: Math.max(1, Math.round(Number(it.ItemNum) * count)) };
    });
    for (let i = 0; i < cost.length; i++) {
      if ((Number(s.items[String(cost[i].ItemId)]) || 0) < cost[i].ItemNum) return fail();
    }
    if (!deductTrainedSoldiers(s, itemId, count)) return fail();
    cost.forEach(function (it) {
      const k = String(it.ItemId);
      const left = (Number(s.items[k]) || 0) - it.ItemNum;
      if (left > 0) s.items[k] = left; else delete s.items[k];
      progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
    });
    const perMs = Math.max(0, Number(cfg.promote_cost_time) || Number(destCfg && destCfg.produce_cost_time) || Number(cfg.produce_cost_time) || 0);
    s.soldierTrain[String(bid)] = {
      buildingId: bid,
      itemId: itemId,
      itemCount: count,
      destItemId: destId,
      beginTime: now,
      endTime: now + perMs * count
    };
    evaluateTasks(s);
    store.save();
    return [
      { name: "SCUpgradeSolidersRespV3", obj: { BuildingId: bid } },
      soldierTrainNotifyObj(s, bid),
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSUpgradeSoliders: function (ctx, body) {
    const s = store.get();
    const itemId = Number(body && body.ItemID) || 0;
    const count = Math.max(0, Math.floor(Number(body && body.ItemCount) || 0));
    const now = Date.now();
    const cfg = soldierCfgById(itemId);
    const destId = nextSoldierCfgId(itemId);
    const destCfg = destId > 0 ? soldierCfgById(destId) : null;
    const fail = function () {
      return [
        { name: "SCUpgradeSoliders", obj: { UpgradeItemID: 0, ItemCount: 0 } },
        soldierUpgradeNotifyObj(s)
      ];
    };
    if (!cfg || !(destId > 0) || !(count > 0) || count > 10000) return fail();
    const active = soldierUpgradeState(s);
    if (active) return fail();
    if (trainedSoldierCount(s, itemId) < count) return fail();
    const rawCost = Array.isArray(cfg.promote_cost) ? cfg.promote_cost : [];
    const cost = config.pairsToItems(rawCost).map(function (it) {
      return { ItemId: it.ItemId, ItemNum: Math.max(1, Math.round(Number(it.ItemNum) * count)) };
    });
    for (let i = 0; i < cost.length; i++) {
      if ((Number(s.items[String(cost[i].ItemId)]) || 0) < cost[i].ItemNum) return fail();
    }
    if (!deductTrainedSoldiers(s, itemId, count)) return fail();
    cost.forEach(function (it) {
      const k = String(it.ItemId);
      const left = (Number(s.items[k]) || 0) - it.ItemNum;
      if (left > 0) s.items[k] = left; else delete s.items[k];
      progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
    });
    const perMs = Math.max(0, Number(cfg.promote_cost_time) || Number(destCfg && destCfg.produce_cost_time) || Number(cfg.produce_cost_time) || 0);
    s.soldierUpgrade = {
      itemId: itemId,
      itemCount: count,
      destItemId: destId,
      beginTime: now,
      endTime: now + perMs * count
    };
    evaluateTasks(s);
    store.save();
    return [
      { name: "SCUpgradeSoliders", obj: { UpgradeItemID: destId, ItemCount: count } },
      soldierUpgradeNotifyObj(s),
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSCollectUpgradeSoliders: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const u = soldierUpgradeState(s);
    if (!u || Number(u.endTime) > now) {
      return [
        { name: "SCCollectUpgradeSoliders", obj: { UpgradeItemID: 0, ItemCount: 0 } },
        soldierUpgradeNotifyObj(s)
      ];
    }
    const destId = Number(u.destItemId) || 0;
    const count = Number(u.itemCount) || 0;
    if (destId > 0 && count > 0) {
      addItem(s, destId, count);
      if (!s.soldiersTrained || typeof s.soldiersTrained !== "object") s.soldiersTrained = {};
      s.soldiersTrained[String(destId)] = (Number(s.soldiersTrained[String(destId)]) || 0) + count;
      bumpCounter(s, "soldiers", count);
    }
    delete s.soldierUpgrade;
    const changed = evaluateTasks(s);
    store.save();
    const out = [
      { name: "SCCollectUpgradeSoliders", obj: { UpgradeItemID: destId, ItemCount: count } },
      soldierUpgradeNotifyObj(s),
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSRefreshHospitalInfoReq: function (ctx, body) {
    const s = store.get();
    hospitalState(s);
    return [
      {
        name: "SCRefreshHospitalInfoResp",
        obj: { Reson: Number(body && body.Reson) || 0, BattleFieldType: Number(body && body.BattleFieldType) || 0 }
      },
      hospitalNotifyFrame(s)
    ];
  },

  CSHealSolidersReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const h = hospitalState(s);
    const battlefield = Number(body && body.BattleFieldType) || 0;
    const rawMap = body && body.HealingSoldiers && typeof body.HealingSoldiers === "object" ? body.HealingSoldiers : {};
    const selected = {};
    let totalCount = 0;
    let valid = true;
    Object.keys(rawMap).forEach(function (k) {
      const id = Number(k) || 0;
      const n = Math.floor(Number(rawMap[k]) || 0);
      if (!(id > 0) || !(n > 0)) return;
      if (!soldierCfgById(id)) { valid = false; return; }
      if ((Number(h.storingSoldiers[String(id)]) || 0) < n) { valid = false; return; }
      selected[String(id)] = n;
      totalCount += n;
    });
    const fail = function () {
      return [
        { name: "SCHealSolidersResp", obj: { HealingSoldiers: {}, IsImmediate: false, IsFreeCure: false, BattleFieldType: battlefield, CostLingYu: 0 } },
        hospitalNotifyFrame(s)
      ];
    };
    if (!valid || !(totalCount > 0)) return fail();
    if (Object.keys(h.healingSoldiers).length > 0) return fail();
    let healMs = 0;
    let costList = [];
    Object.keys(selected).forEach(function (k) {
      const id = Number(k);
      const n = selected[k];
      const cfg = soldierCfgById(id) || {};
      healMs += Math.max(0, Number(cfg.heal_cost_time) || 0) * n;
      config.pairsToItems(cfg.heal_cost || []).forEach(function (it) {
        let hit = null;
        for (let i = 0; i < costList.length; i++) {
          if (Number(costList[i].ItemId) === Number(it.ItemId)) { hit = costList[i]; break; }
        }
        const add = Math.max(1, Math.round(Number(it.ItemNum) * n));
        if (hit) hit.ItemNum += add;
        else costList.push({ ItemId: it.ItemId, ItemNum: add });
      });
    });
    const freeAvail = Math.max(0, (Number(h.freeHealBonus) || 0) + (Number(s.player && s.player.freeHealNum) || 0) - (Number(h.usedFreeHealCount) || 0));
    const freeCount = Math.min(totalCount, freeAvail);
    const isFreeCure = freeCount === totalCount && freeCount > 0;
    const paidCount = totalCount - freeCount;
    if (paidCount <= 0) costList = [];
    else if (freeCount > 0) {
      costList = costList.map(function (it) {
        return { ItemId: it.ItemId, ItemNum: Math.max(1, Math.ceil(Number(it.ItemNum) * paidCount / totalCount)) };
      });
    }
    for (let i = 0; i < costList.length; i++) {
      if ((Number(s.items[String(costList[i].ItemId)]) || 0) < costList[i].ItemNum) return fail();
    }
    const isImmediate = !!(body && body.IsImmediate);
    const instantMs = isFreeCure ? 0 : healMs;
    let costLingYu = 0;
    if (isImmediate && instantMs > 0) {
      costLingYu = lingyuPriceForMs(instantMs);
      if ((Number(s.items["2"]) || 0) < costLingYu) return fail();
    } else if (isImmediate) {
      costLingYu = 0;
    }
    costList.forEach(function (it) {
      const k = String(it.ItemId);
      const left = (Number(s.items[k]) || 0) - it.ItemNum;
      if (left > 0) s.items[k] = left; else delete s.items[k];
      progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
    });
    if (isImmediate && costLingYu > 0) {
      const left = (Number(s.items["2"]) || 0) - costLingYu;
      if (left > 0) s.items["2"] = left; else delete s.items["2"];
      progressTrack.trackItemSpent(s, 2, costLingYu);
    }
    if (freeCount > 0) h.usedFreeHealCount = Math.max(0, (Number(h.usedFreeHealCount) || 0) + freeCount);
    Object.keys(selected).forEach(function (k) {
      const id = Number(k);
      const left = (Number(h.storingSoldiers[String(id)]) || 0) - selected[k];
      if (left > 0) h.storingSoldiers[String(id)] = left; else delete h.storingSoldiers[String(id)];
      h.healingSoldiers[String(id)] = (Number(h.healingSoldiers[String(id)]) || 0) + selected[k];
    });
    h.beginTime = now;
    h.endTime = (isImmediate || isFreeCure) ? now : now + healMs;
    h.mutualAided = false;
    const changed = evaluateTasks(s);
    store.save();
    const out = [
      {
        name: "SCHealSolidersResp",
        obj: {
          HealingSoldiers: selected,
          IsImmediate: isImmediate,
          IsFreeCure: isFreeCure,
          BattleFieldType: battlefield,
          CostLingYu: costLingYu
        }
      },
      hospitalNotifyFrame(s),
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSCollectHealSolidersReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const h = hospitalState(s);
    const scene = Number(body && body.Scene) || 0;
    const battlefield = Number(body && body.BattleFieldType) || 0;
    const collected = {};
    const hasHealing = Object.keys(h.healingSoldiers).length > 0;
    if (!hasHealing || Number(h.endTime) > now) {
      return [
        { name: "SCCollectHealSolidersResp", obj: { CollectedSoldiers: {}, Scene: scene, BattleFieldType: battlefield } },
        hospitalNotifyFrame(s)
      ];
    }
    Object.keys(h.healingSoldiers).forEach(function (k) {
      const id = Number(k) || 0;
      const n = Math.floor(Number(h.healingSoldiers[k]) || 0);
      if (!(id > 0) || !(n > 0)) return;
      collected[String(id)] = n;
      addItem(s, id, n);
      if (!s.soldiersTrained || typeof s.soldiersTrained !== "object") s.soldiersTrained = {};
      s.soldiersTrained[String(id)] = (Number(s.soldiersTrained[String(id)]) || 0) + n;
      bumpCounter(s, "soldiers", n);
    });
    h.healingSoldiers = {};
    h.beginTime = 0;
    h.endTime = 0;
    h.mutualAided = false;
    const changed = evaluateTasks(s);
    store.save();
    const out = [
      { name: "SCCollectHealSolidersResp", obj: { CollectedSoldiers: collected, Scene: scene, BattleFieldType: battlefield } },
      hospitalNotifyFrame(s),
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSSoldierHealSpeedUpReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const h = hospitalState(s);
    const battlefield = Number(body && body.BattleFieldType) || 0;
    const leftMs = Math.max(0, Number(h.endTime) - now);
    const fail = function () {
      return [
        { name: "SCSoldierHealSpeedUpResp", obj: { Lingyu: false, LeftItems: [], BattleFieldType: battlefield, RealCostItems: {} } },
        hospitalNotifyFrame(s)
      ];
    };
    if (leftMs <= 0 || Object.keys(h.healingSoldiers).length === 0) return fail();
    if (body && body.Lingyu) {
      const price = lingyuPriceForMs(leftMs);
      if ((Number(s.items["2"]) || 0) < price) return fail();
      if (price > 0) {
        const left = (Number(s.items["2"]) || 0) - price;
        if (left > 0) s.items["2"] = left; else delete s.items["2"];
        progressTrack.trackItemSpent(s, 2, price);
      }
      h.endTime = now;
      evaluateTasks(s);
      store.save();
      return [
        { name: "SCSoldierHealSpeedUpResp", obj: { Lingyu: true, LeftItems: [], BattleFieldType: battlefield, RealCostItems: {} } },
        hospitalNotifyFrame(s),
        { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
      ];
    }
    const costItems = Array.isArray(body && body.CostItems) ? body.CostItems : [];
    const agg = {};
    costItems.forEach(function (it) {
      const id = Number(it && (it.ItemId != null ? it.ItemId : it.Id)) || 0;
      const n = Math.max(0, Math.floor(Number(it && (it.Count != null ? it.Count : it.ItemNum)) || 0));
      if (id > 0 && n > 0) agg[String(id)] = (agg[String(id)] || 0) + n;
    });
    let speedMs = 0;
    let ok = Object.keys(agg).length > 0;
    Object.keys(agg).forEach(function (k) {
      const per = speedupItemDurationMs(Number(k));
      if (!(per > 0) || (Number(s.items[k]) || 0) < agg[k]) ok = false;
      else speedMs += per * agg[k];
    });
    if (!ok) return fail();
    const realCost = {};
    const leftItems = [];
    Object.keys(agg).forEach(function (k) {
      const left = (Number(s.items[k]) || 0) - agg[k];
      if (left > 0) s.items[k] = left; else delete s.items[k];
      progressTrack.trackItemSpent(s, Number(k), agg[k]);
      realCost[String(Number(k))] = agg[k];
      if (left > 0) leftItems.push({ ItemId: Number(k), ItemNum: left });
    });
    progressTrack.trackSpeedUpMs(s, speedMs);
    h.endTime = Math.max(now, Number(h.endTime) - speedMs);
    evaluateTasks(s);
    store.save();
    return [
      {
        name: "SCSoldierHealSpeedUpResp",
        obj: { Lingyu: false, LeftItems: leftItems, BattleFieldType: battlefield, RealCostItems: realCost }
      },
      hospitalNotifyFrame(s),
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSTechnologyUpgradeReq: function (ctx, body) {
    const s = store.get();
    const tech = ensureTechnology(s);
    const nodeId = Number(body && body.CfgNodeId) || 0;
    const cell = gongfaCellRow(nodeId);
    const cur = tech.nodes[String(nodeId)] || { level: 0, status: 0, startTime: 0, endTime: 0 };
    if (!cell || (Number(cur.status) === 2 && Number(cur.endTime) > Date.now())) {
      return [{ name: "SCTechnologyUpgradeResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, cur) } }];
    }
    const lv = Number(cur.level) || 0;
    const cap = Number(cell.level_cap) || 1;
    if (lv >= cap) {
      return [{ name: "SCTechnologyUpgradeResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, cur) } }];
    }
    const sub = gongfaSubRow(nodeId, lv);
    if (!sub || !Array.isArray(sub.consume) || !sub.consume.length) {
      return [{ name: "SCTechnologyUpgradeResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, cur) } }];
    }
    if (!gongfaUnlockOk(s, sub) || !gongfaPrereqOk(s, sub) || gongfaUpgradingCount(s) >= 2) {
      return [{ name: "SCTechnologyUpgradeResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, cur) } }];
    }
    const cost = config.pairsToItems(sub.consume);
    for (let i = 0; i < cost.length; i++) {
      if ((Number(s.items[String(cost[i].ItemId)]) || 0) < cost[i].ItemNum) {
        return [
          { name: "SCTechnologyUpgradeResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, cur) } },
          { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
        ];
      }
    }
    cost.forEach(function (it) {
      s.items[String(it.ItemId)] = (Number(s.items[String(it.ItemId)]) || 0) - it.ItemNum;
      if (s.items[String(it.ItemId)] <= 0) delete s.items[String(it.ItemId)];
      progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
    });
    const now = Date.now();
    const dur = Math.max(0, Number(sub.time) || 0);
    const next = {
      level: lv,
      status: dur > 0 ? 2 : 1,
      startTime: now,
      endTime: dur > 0 ? now + dur : 0
    };
    if (dur <= 0) {
      next.level = lv + 1;
    }
    tech.nodes[String(nodeId)] = next;
    const changed = evaluateTasks(s);
    store.save();
    const out = [];
    if (dur <= 0) {
      out.push({ name: "SCTechnologyUpgradeCompleteResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, next) } });
    } else {
      out.push({ name: "SCTechnologyUpgradeResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, next) } });
    }
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSTechnologyUpgradeCompleteReq: function (ctx, body) {
    const s = store.get();
    const tech = ensureTechnology(s);
    const nodeId = Number(body && body.CfgNodeId) || 0;
    const rec = tech.nodes[String(nodeId)];
    const now = Date.now();
    if (!rec || Number(rec.status) !== 2) {
      return [{ name: "SCTechnologySpeedInfoResp", obj: { RoleId: s.player.roleId, TechnologyNodeList: rec ? [gongfaNodeStruct(nodeId, rec)] : [] } }];
    }
    if (Number(rec.endTime) > now) {
      return [{ name: "SCTechnologySpeedInfoResp", obj: { RoleId: s.player.roleId, TechnologyNodeList: [gongfaNodeStruct(nodeId, rec)] } }];
    }
    rec.level = (Number(rec.level) || 0) + 1;
    rec.status = 1;
    rec.startTime = 0;
    rec.endTime = 0;
    const changed = evaluateTasks(s);
    store.save();
    const out = [{ name: "SCTechnologyUpgradeCompleteResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, rec) } }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSTechnologyUpgradeSpeedReq: function (ctx, body) {
    const s = store.get();
    const tech = ensureTechnology(s);
    const nodeId = Number(body && body.CfgNodeId) || 0;
    const rec = tech.nodes[String(nodeId)];
    if (!rec || Number(rec.status) !== 2) {
      return [{ name: "SCTechnologySpeedInfoResp", obj: { RoleId: s.player.roleId, TechnologyNodeList: rec ? [gongfaNodeStruct(nodeId, rec)] : [] } }];
    }
    const items = (body && body.Items) || {};
    const keys = Object.keys(items);
    let reduceMs = 0;
    const spend = [];
    for (let i = 0; i < keys.length; i++) {
      const iid = Number(keys[i]);
      const cnt = Math.max(0, Math.floor(Number(items[keys[i]]) || 0));
      if (!(iid > 0) || cnt <= 0) continue;
      const per = iid === 1020 ? 60000 : speedupItemDurationMs(iid);
      if (!(per > 0)) continue;
      const have = Number(s.items[String(iid)]) || 0;
      const use = Math.min(have, cnt);
      if (use > 0) {
        spend.push({ iid: iid, cnt: use });
        reduceMs += per * use;
      }
    }
    if (!spend.length) {
      return [{ name: "SCTechnologySpeedInfoResp", obj: { RoleId: s.player.roleId, TechnologyNodeList: [gongfaNodeStruct(nodeId, rec)] } }];
    }
    spend.forEach(function (it) {
      s.items[String(it.iid)] = (Number(s.items[String(it.iid)]) || 0) - it.cnt;
      if (s.items[String(it.iid)] <= 0) delete s.items[String(it.iid)];
      progressTrack.trackItemSpent(s, it.iid, it.cnt);
    });
    progressTrack.trackSpeedUpMs(s, reduceMs);
    const now = Date.now();
    rec.endTime = Math.max(now, Number(rec.endTime) - reduceMs);
    let out;
    if (Number(rec.endTime) <= now) {
      rec.level = (Number(rec.level) || 0) + 1;
      rec.status = 1;
      rec.startTime = 0;
      rec.endTime = 0;
      out = [{ name: "SCTechnologyUpgradeCompleteResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, rec) } }];
    } else {
      out = [{ name: "SCTechnologyUpgradeSpeedResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, rec) } }];
    }
    const changed = evaluateTasks(s);
    store.save();
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSTechnologyCancel: function (ctx, body) {
    const s = store.get();
    const tech = ensureTechnology(s);
    const nodeId = Number(body && body.CfgNodeId) || 0;
    const rec = tech.nodes[String(nodeId)];
    if (rec && Number(rec.status) === 2) {
      rec.status = 1;
      rec.startTime = 0;
      rec.endTime = 0;
      store.save();
    }
    return [{ name: "SCTechnologyCancel", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, rec || { level: 0, status: 0 }), Rewards: [] } }];
  },

  CSTechnologyUpgradeOneKeyReq: function (ctx, body) {
    const s = store.get();
    const tech = ensureTechnology(s);
    const nodeId = Number(body && body.CfgNodeId) || 0;
    const rec = tech.nodes[String(nodeId)];
    if (rec && Number(rec.status) === 2) {
      rec.level = (Number(rec.level) || 0) + 1;
      rec.status = 1;
      rec.startTime = 0;
      rec.endTime = 0;
      store.save();
    }
    return [{ name: "SCTechnologyUpgradeOneKeyResp", obj: { RoleId: s.player.roleId, Technology: gongfaNodeStruct(nodeId, rec || { level: 0, status: 0 }) } }];
  },

  CSPing: function (ctx, body) {
    const out = [{ name: "SCPong", obj: { ServerTS: Date.now() } }];
    const session = getSession(ctx);
    const s = store.get();
    if (!s) return out;
    const slg = s.slg;
    // Login pushes can race the lazy-loaded MainBundleScript, leaving the
    // shop model without data (坊市 panel renders empty). Re-push the shop
    // info on the first few heartbeats of THIS connection after login.
    if (session && (session.shopInfoPushes || 0) < 3) {
      session.shopInfoPushes = (session.shopInfoPushes || 0) + 1;
      out.push({ name: "SCShopInfo", obj: { Infos: shopInfosObj(s) } });
    }
    // World-map nodes are pushed after the async scene switch; retry on
    // heartbeats until the client has had time to finish loading the map.
    if (slg && slg.nodePushLeft > 0 && Date.now() >= (slg.nodePushAt || 0)) {
      slg.nodePushLeft -= 1;
      slg.nodePushAt = Date.now() + 4000;
      const nowMs = Date.now();
      out.push({
        name: "SCNotifySceneMessages",
        obj: {
          Vwid: slg.worldId,
          Finish: true,
          messages: ensureSlg(s).nodes
            .filter(function (n) { return !(n.deadUntil && n.deadUntil > nowMs); })
            .map(function (n) {
              return { SCMapNodeUpdate: slgNodeObj(n) };
            })
        }
      });
    }
    return out;
  },

  CSLogoff: function (ctx, body) {
    const session = getSession(ctx);
    if (session && session.saveKey) {
      try {
        store.runWithSave(session.saveKey, function () { store.save(); });
      } catch (e) { /* ignore */ }
    }
    if (session) {
      if (session.roleId) {
        try { accounts.revokeReLoginToken(session.roleId, session.token || ""); } catch (e) {}
      }
      clearSessionSaveBinding(session);
      session.authed = false;
      session.token = "";
    }
    return [{ name: "SCLogoff", obj: { Reason: 0 } }];
  },

  // ---- role creation / newbie guide (original client flow) ----
  CSSelectProfessionReq: function (ctx, body) {
    const s = store.get();
    if (!s) return [];
    const rawPid = Number(body && body.ProfessionId);
    // Only professions 1 and 2 exist; keep the current choice on invalid ids.
    if (rawPid !== 1 && rawPid !== 2) {
      return [{
        name: "CSSelectProfessionResp",
        obj: { Role: roleInfo(s.player, s) }
      }];
    }
    const pid = rawPid;
    s.player.professionId = pid;
    // Client RoleInfo setter derives ProfessionId from Sex (0=Female->2, 1=Male->1),
    // so keep Sex consistent with the chosen profession on the response echo.
    s.player.sex = pid === 2 ? 0 : 1;
    if (!Number(s.player.realm)) s.player.realm = 1;
    store.save();
    return [{
      name: "CSSelectProfessionResp",
      obj: { Role: roleInfo(s.player, s) }
    }];
  },

  CSRoleShenTongGuideSelect: function (ctx, body) {
    const s = store.get();
    const out = [{ name: "SCRoleShenTongGuideSelect", obj: {} }];
    if (!s) return out;
    const guideSelectId = Number(body && body.GuideSelectId) || 0;
    if (!s.guide || typeof s.guide !== "object") s.guide = {};
    s.guide.shentongSelectId = guideSelectId;
    const row = config.guideSelect(guideSelectId);
    const effectId = row ? Number(row.effect) || 0 : 0;
    if (effectId > 0) {
      const st = ensureShentong(s);
      if (!st.list.some(function (x) { return Number(x.shenTongId) === effectId; })) {
        st.list.push({ shenTongId: effectId, level: 1 });
      }
      if (st.equipped.indexOf(effectId) < 0) {
        let slot = st.equipped.indexOf(0);
        if (slot < 0) slot = 0;
        st.equipped[slot] = effectId;
      }
      out.push({
        name: "SCRoleShenTongUpdate",
        obj: {
          ShenTongs: [{ ShenTongId: effectId, Level: 1 }],
          EquippedShenTongs: st.equipped.map(Number)
        }
      });
    }
    store.save();
    return out;
  },

  // Client-side settings / UI state, persisted server-side in kvStorage.
  CSUpdateKVStorageReq: function (ctx, body) {
    const s = store.get();
    if (!s) return [];
    if (!s.kvStorage || typeof s.kvStorage !== "object") s.kvStorage = {};
    const kvs = (body && body.KVs) || {};
    const now = Date.now();
    const outKVs = [];
    const prevGuideDone = s.kvStorage["GuidePoint_0"] ? String(s.kvStorage["GuidePoint_0"].value) : "";
    let guideJustDone = false;
    Object.keys(kvs).forEach(function (k) {
      const v = String(kvs[k] == null ? "" : kvs[k]);
      s.kvStorage[k] = { value: v, time: now };
      if (k === "GuidePoint_0" && v === "1" && prevGuideDone !== "1") guideJustDone = true;
      outKVs.push({ Key: String(k), Value: v, LastUpdateTime: now });
    });
    store.save();
    const out = [{
      name: "SCUpdateKVStorageResp",
      obj: {
        RoleId: s.player.roleId,
        KVs: outKVs
      }
    }];
    // If the main hall already reached Lv5 before the last guide point was
    // written, release the activity hall now instead of waiting for a relogin.
    if (guideJustDone && buildingLevel(s, 1001) >= 5) {
      out.push({ name: "SCNotifyAllActivityInfo", obj: { Infos: activityInfosObj(s, 0) } });
    }
    return out;
  },

  CSGetKVStorageReq: function (ctx, body) {
    const s = store.get();
    if (!s) return [];
    if (!s.kvStorage || typeof s.kvStorage !== "object") s.kvStorage = {};
    const reqKeys = body && Array.isArray(body.Keys) ? body.Keys : null;
    return [{
      name: "SCGetKVStorageResp",
      obj: {
        TargetRoleId: s.player.roleId,
        KVs: kvStorageList(s, reqKeys)
      }
    }];
  },

  // Fight-queue energy (separate from the stamina item) with time recovery.
  CSFightQueueEnergyRecoverReq: function (ctx, body) {
    const s = store.get();
    if (!s.fightQueue) s.fightQueue = { energy: 100, last: Date.now() };
    const fq = s.fightQueue;
    const max = 100;
    const perMs = 6 * 60 * 1000; // one energy per 6 minutes
    const now = Date.now();
    const gained = Math.floor((now - (fq.last || now)) / perMs);
    if (gained > 0 && fq.energy < max) {
      fq.energy = Math.min(max, fq.energy + gained);
      fq.last = now;
      store.save();
    } else if (fq.energy >= max) {
      fq.last = now;
    }
    return [{
      name: "SCFightQueueEnergyRecoverResp",
      obj: {
        RoleId: s.player.roleId,
        LastUpdateTime: fq.last,
        Energy: fq.energy,
        NextFreeEnergyClaimTime: 0
      }
    }];
  },

  // ---- misc client-driven state ----
  CSLatency: function (ctx, body) {
    return [{ name: "SCLatency", obj: {} }];
  },

  CSWatchMapReq: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const bx = body && Number(body.X);
    const by = body && Number(body.Y);
    return [{
      name: "SCWatchMapResp",
      obj: {
        // Proto default 0 must not override the player's position.
        X: (Number.isFinite(bx) && bx > 0) ? bx : slg.x,
        Y: (Number.isFinite(by) && by > 0) ? by : slg.y,
        Vwid: (body && Number(body.Vwid)) || slg.worldId || 1
      }
    }];
  },

  CSUpdateBattleObjectReq: function (ctx, body) {
    const s = store.get();
    const battleTypeId = Number(body && body.battleTypeId) || 0;
    const stageId = Number(body && body.battleStageId) || (s.battle && s.battle.stage) || 1001;
    const bundle = pveStageBattleBundle(s, stageId);
    return [{
      name: "SCUpdateBattleObjectResp",
      obj: {
        Attacker: bundle.attacker,
        battleTypeId: battleTypeId,
        withSoliders: !!(body && body.withSoliders)
      }
    }];
  },

  CSGetShiTuReceivedAppliesReq: function (ctx, body) {
    return [{
      name: "SCGetShiTuReceivedAppliesResp",
      obj: { InfoType: Number(body && body.InfoType) || 0, Infos: [] }
    }];
  },

  CSFairyLotteryV2GroupReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    return [{
      name: "SCFairyLotteryV2GroupResp",
      obj: {
        LotteryGroup: [fairyLotteryGroupObj(s, 1, now), fairyLotteryGroupObj(s, 2, now)],
        ChestInfo: fairyLotteryChestInfo(s)
      }
    }];
  },

  CSPersonalInfoReq: function (ctx, body) {
    const s = store.get();
    const build = function (st) {
      const p = st.player;
      const g = st.guild || null;
      const couple = st.couple || {};
      return {
        RoleId: p.roleId,
        Name: p.name,
        Icon: "",
        Sex: Number(p.sex) === 0 ? 0 : 1,
        Level: Number(p.level) || 1,
        Realm: Number(p.realm) || 1,
        CombatScore: playerCombatScore(st),
        ProfessionId: Number(p.professionId) || 0,
        ServerId: p.serverId,
        OrgServerId: p.serverId,
        GuildId: g ? g.id : 0,
        GuildName: g ? g.name : "",
        GuildPosition: g ? 1 : 0,
        GuildSimpleName: g ? (g.simpleName || g.name) : "",
        UserId: p.userId,
        JuLingZhenLevel: buildingLevel(st, 1001),
        CreateTime: Number(p.createTime) || Number(st.createdAt) || Date.now(),
        ServerCreateTime: Number(st.createdAt) || Number(p.createTime) || Date.now(),
        SeasonCreateTimeSec: Math.floor((Number(st.createdAt) || Date.now()) / 1000),
        CoupleRoleId: Number(couple.partnerRoleId) || 0,
        LikeCount: Number(st.social && st.social.likeCount) || 0,
        VipLevel: 0
      };
    };
    const wanted = [];
    const single = Number(body && body.RoleId) || 0;
    if (single > 0) wanted.push(single);
    ((body && body.RoleIdList) || []).forEach(function (id) { if (Number(id) > 0) wanted.push(Number(id)); });
    const infos = [];
    if (wanted.length) {
      const seen = new Set();
      wanted.forEach(function (rid) {
        if (seen.has(rid)) return;
        seen.add(rid);
        if (rid === Number(s.player.roleId)) { infos.push(build(s)); return; }
        const key = findSaveKeyByRoleId(rid);
        const st = key ? store.peekSave(key) : null;
        if (st && st.player) infos.push(build(st));
      });
    }
    if (!infos.length) infos.push(build(s));
    return [{
      name: "SCPersonalInfoResp",
      obj: { RoleId: s.player.roleId, PersonalInfos: infos }
    }];
  },

  // ---- 限时运营活动：通用领奖入口 CSGetActivityRewardReq ----
  CSGetActivityRewardReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const rewardId = Number(body && body.RewardId) || 0;
    const actType = activityTypeOf(activityId);
    const ast = activityState(s, activityId);
    const d = astData(ast);
    let items = [];

    const grantAndMark = function (key, pairs) {
      const granted = addRewardPairs(s, pairs, items);
      if (granted.length && ast.rewarded.indexOf(key) < 0) ast.rewarded.push(key);
      return granted.length > 0;
    };

    if (actType === 41) {
      // 基金：按配置档位领取；需已购买基金礼包并达到进度。
      const fund = (config.rawTable("act_fund_tbfund") || []).find(function (r) { return Number(r.id) === activityId; });
      const rows = (config.rawTable("act_fund_tbfundreward") || []).filter(function (r) { return Number(r.group) === activityId; });
      const bought = activityCommodityIds(s, activityId, actType, ast).indexOf(Number(fund && fund.gift)) >= 0;
      const progress = fund && Number(fund.type) === 2 ? 1 : buildingLevel(s, 1001);
      const candidates = rows.filter(function (r) {
        if (rewardId > 0 && Number(r.id) !== rewardId) return false;
        if (rewardId === 0 && Number(r.id) !== Number(rows[0] && rows[0].id)) return false;
        return progress >= (Number(r.progress) || 0) && ast.rewarded.indexOf(Number(r.id)) < 0;
      });
      if (bought) {
        candidates.forEach(function (r) { grantAndMark(Number(r.id), r.reward); });
      }
    } else if (actType === 15) {
      // 累计充值：按充值积分（score_item）解锁，RewardId 为档位配置 id。
      const ctrl = activityTotalChargeControl(activityId);
      const scoreItem = ctrl && Array.isArray(ctrl.score_item) && ctrl.score_item.length ? Number(ctrl.score_item[0][0]) : 0;
      const score = scoreItem > 0 ? (Number(s.items[String(scoreItem)]) || 0) : 0;
      const rows = (config.rawTable("act_totalcharge_tblccontent") || []).filter(function (r) {
        return Number(r.group) === activityId;
      }).sort(function (a, b) { return Number(a.num) - Number(b.num); });
      rows.forEach(function (r) {
        if (rewardId > 0 && Number(r.id) !== rewardId) return;
        if (score >= (Number(r.num) || 0) && ast.rewarded.indexOf(Number(r.id)) < 0) {
          grantAndMark(Number(r.id), r.reward);
        }
      });
      // 连续充值/累充二期（TbLc2Content，按累计充值金额判断）
      if (rewardId === 0) {
        const rows2 = (config.rawTable("act_totalcharge_tblc2content") || []).filter(function (r) {
          return Number(r.act_id) === activityId;
        });
        const rState = rechargeState(s, Date.now());
        let amount = 0;
        Object.keys(rState.history).forEach(function (gid) {
          const g = config.gift(Number(gid));
          if (g) amount += (Number(g.price) || 0) * (Number(rState.history[gid]) || 0);
        });
        rows2.forEach(function (r) {
          if (amount >= (Number(r.amount) || 0) && ast.rewarded.indexOf(Number(r.id)) < 0) {
            grantAndMark(Number(r.id), r.reward);
          }
        });
      }
    } else if (actType === 38) {
      // 转盘进度奖励：Rewarded 记录进度档位下标。
      const conf = (config.rawTable("act_turntable_tbturntable") || []).find(function (r) { return Number(r.id) === activityId; });
      const groups = Array.isArray(conf && conf.progress_group) ? conf.progress_group : [];
      const idx = Math.max(0, Math.min(groups.length - 1, Number(d.groupIndex) || 0));
      const pg = Number(groups[idx]) || 0;
      const rows = (config.rawTable("act_turntable_tbturntableprogressgroup") || []).filter(function (r) {
        return Number(r.progress_group) === pg;
      }).sort(function (a, b) { return Number(a.progress_number) - Number(b.progress_number); });
      const total = Number(d.totalDraws) || 0;
      rows.forEach(function (r, i) {
        let hit = false;
        if (rewardId === i + 1 || rewardId === Number(r.progress_number)) hit = true;
        if (rewardId === 0 && i === rows.findIndex(function (x) { return total >= (Number(x.progress_number) || 0) && ast.rewarded.indexOf(rows.indexOf(x)) < 0; })) hit = true;
        if (rewardId === 0) {
          if (total >= (Number(r.progress_number) || 0) && ast.rewarded.indexOf(i) < 0) {
            grantAndMark(i, r.progress_rewards);
          }
          return;
        }
        if (hit && total >= (Number(r.progress_number) || 0) && ast.rewarded.indexOf(i) < 0) {
          grantAndMark(i, r.progress_rewards);
        }
      });
    } else if (actType === 89) {
      // 金字塔进度奖励（按累计抽取轮数/次数）：
      const rows = (config.rawTable("act_pyramid_tbprogressreward") || []).filter(function (r) {
        return Number(r.activity_id) === activityId;
      }).sort(function (a, b) { return Number(a.round) - Number(b.round); });
      const total = Number(d.totalDrawCount) || 0;
      rows.forEach(function (r) {
        if (rewardId > 0 && Number(r.task_id) !== rewardId && Number(r.round) !== rewardId) return;
        if (total >= (Number(r.round) || 0) && ast.rewarded.indexOf(Number(r.task_id)) < 0) {
          grantAndMark(Number(r.task_id), r.reward_id);
        }
      });
    } else if (activityMinigames && activityMinigames.rewardFor(s, activityId, actType, rewardId, ast, grantAndMark)) {
      // 新限时运营小游戏（元宝树/赐福/开箱/炸弹/大富翁/宾果/方块）的进度档位领奖
      // 已在子系统内完成校验与发放。
    } else {
      // 其他活动：若 Rewarded 里记录过对应配置（如通用积分档位），按映射发放。
      const score = activityScoreValue(s, activityId, actType, ast);
      if (rewardId > 0 && score >= rewardId && ast.rewarded.indexOf(rewardId) < 0) {
        const row = (config.rawTable("act_power_target_tbact_power_target") || []).find(function (r) {
          return Number(r.activity_id) === activityId && (Number(r.target) === rewardId || Number(r.score) === rewardId);
        });
        if (row && Array.isArray(row.reward)) grantAndMark(rewardId, row.reward);
      }
    }

    if (items.length) store.save();
    const out = [{ name: "SCGetActivityRewardResp", obj: { Items: items, ActivityId: activityId, RewardId: rewardId } }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  // ---- 活动大奖播报 ----
  CSQueryActivityGrandPrizeInfoReq: function (ctx, body) {
    const activityId = Number(body && body.ActivityId) || 0;
    const beginTime = Number(body && body.BeginTime) || 0;
    return [{
      name: "SCQueryActivityGrandPrizeInfoResp",
      obj: {
        Infos: [{
          ActivityId: activityId,
          BeginTime: beginTime,
          Items: []
        }]
      }
    }];
  },

  // ---- 转盘抽奖 ----
  CSTurnTableSpinReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const cnt = Math.max(1, Math.min(100, Number(body && body.Cnt) || 1));
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const conf = (config.rawTable("act_turntable_tbturntable") || []).find(function (r) { return Number(r.id) === activityId; });
    const items = [];
    const rewardIds = [];
    if (conf) {
      const drawItem = Number(conf.draw_item) || 0;
      const cost = drawItem > 0 ? cnt : 0;
      const costItem = cost > 0 ? consumeItems(s, drawItem, cost) : true;
      if (costItem) {
        const groups = Array.isArray(conf.possibility_group) ? conf.possibility_group.map(Number) : [];
        const slugs = (config.rawTable("act_turntable_tbturntableposssibilitygroup") || []).filter(function (r) {
          return groups.indexOf(Number(r.possibility_group)) >= 0;
        });
        for (let i = 0; i < cnt; i++) {
          const pick = pickWeighted(slugs, function (r) { return Number(r.possibility_rights) || 0; });
          if (!pick) continue;
          const rewards = config.pairsToItems(pick.possibility_item);
          rewards.forEach(function (it) {
            addItem(s, it.ItemId, it.ItemNum);
            items.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
          });
          rewardIds.push(Number(pick.id) || 0);
        }
        d.totalDraws = (Number(d.totalDraws) || 0) + cnt;
        d.groupIndex = Number(d.groupIndex) || 0;
        const pg = Array.isArray(conf.progress_group) ? conf.progress_group[Math.min(d.groupIndex, conf.progress_group.length - 1)] : 0;
        const prows = (config.rawTable("act_turntable_tbturntableprogressgroup") || []).filter(function (r) {
          return Number(r.progress_group) === Number(pg);
        });
        d.maxProgress = Math.max(Number(d.maxProgress) || 0, ...prows.map(function (r) { return Number(r.progress_number) || 0; }));
        store.save();
      }
    }
    const out = [{ name: "SCTurnTableSpinResp", obj: { ActivityId: activityId, Items: items, RewardIds: rewardIds } }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  CSTurnTableSwitchReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const idx = Math.max(0, Number(body && body.GroupIndex) || 0);
    const ast = activityState(s, activityId);
    astData(ast).groupIndex = idx;
    store.save();
    return [
      { name: "SCTurnTableSwitchResp", obj: { ActivityId: activityId, GroupIndex: idx } },
      activityInfoPush(s, activityId)
    ].filter(Boolean);
  },

  // ---- 战令（BattlePass）----
  CSActivityBattlePassBuyCounterReq: function (ctx, body) {
    const s = store.get();
    const bpId = Number(body && body.ActivityId) || 0;
    const ast = activityState(s, bpId);
    const d = astData(ast);
    const row = (config.rawTable("act_battlepass_tbbattlepass") || []).find(function (r) { return Number(r.id) === bpId; });
    const gifts = row && Array.isArray(row.gift) ? row.gift.map(Number) : [];
    const bought = gifts.some(function (gid) { return activityCommodityIds(s, bpId, 32, ast).indexOf(gid) >= 0; });
    if (bought) {
      d.paid = 1;
      store.save();
    }
    return [
      { name: "SCActivityBattlePassBuyCounterResp", obj: { ActivityId: bpId } },
      activityInfoPush(s, bpId)
    ].filter(Boolean);
  },

  // ---- 基金/累充等活动的通用购买后刷新（CSBuyGiftRewardReq 已处理发货） ----

  // ---- Corona 转盘 ----
  CSActCoronaDrawReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.CfgId) || 0;
    const wheelId = Number(body && body.WheelId) || 0;
    const isFree = !!(body && body.IsFree);
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const conf = coronaWheelConf(wheelId);
    let count = Math.max(1, Math.min(10, Number(body && body.Count) || 1));
    const w = coronaWheelState(activityId, ast, wheelId);
    const nowSec = Math.floor(Date.now() / 1000);
    const items = [];
    const selected = [];
    let ok = !!conf;
    if (ok && isFree) {
      const freeTimes = Number(conf.free_times) || 0;
      const interval = Number(conf.free_interval_sec) || 0;
      const last = Number(w.freeDrawTime) || 0;
      if (freeTimes <= 0 || (last > 0 && interval > 0 && nowSec < last + interval)) ok = false;
      else count = 1;
    }
    if (ok && !isFree) {
      const costItem = Array.isArray(conf.cost_item) ? Number(conf.cost_item[0]) || 0 : 0;
      const costNum = Array.isArray(conf.cost_item) ? Math.max(1, Number(conf.cost_item[1]) || 1) : 0;
      ok = costItem > 0 && consumeItems(s, costItem, costNum * count);
    }
    if (ok) {
      if (isFree) w.freeDrawTime = nowSec;
      const pools = coronaPools(wheelId);
      const resetLeft = function () {
        w.leftItem = coronaDefaultLeft(wheelId);
        w.rounds = (Number(w.rounds) || 0) + 1;
        w.totalDrawCount = 0;
      };
      for (let i = 0; i < count; i++) {
        const alive = pools.filter(function (p) { return (Number(w.leftItem[String(p.pool_id)]) || 0) > 0; });
        if (!alive.length) { resetLeft(); }
        const pool = pickWeighted(alive.length ? alive : pools, function (p) {
          return Number(Array.isArray(p.reward_random) && p.reward_random[0]) || 100;
        });
        if (!pool) continue;
        const pid = Number(pool.pool_id);
        w.leftItem[String(pid)] = Math.max(0, (Number(w.leftItem[String(pid)]) || 0) - 1);
        w.totalDrawCount = (Number(w.totalDrawCount) || 0) + 1;
        selected.push(pid);
        const rewards = config.pairsToItems(pool.reward_id);
        rewards.forEach(function (it) {
          addItem(s, it.ItemId, it.ItemNum);
          w.historyReward[String(it.ItemId)] = (Number(w.historyReward[String(it.ItemId)]) || 0) + it.ItemNum;
          items.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
        });
        const remain = pools.reduce(function (a, p) { return a + Math.max(0, Number(w.leftItem[String(p.pool_id)]) || 0); }, 0);
        if (remain <= 0) resetLeft();
      }
      const inc = (Number(conf.point_increase) || 0) * count;
      d.score = (Number(d.score) || 0) + inc;
      d.dailyScore = (Number(d.dailyScore) || 0) + inc;
      d.historyCount = (Number(d.historyCount) || 0) + count;
      store.save();
    }
    const out = [{
      name: "SCActCoronaDrawResp",
      obj: { CfgId: activityId, WheelInfo: coronaWheelObj(wheelId, w), Items: items, SelectedPoolId: selected }
    }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  CSActCoronaSetBigRewardReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.CfgId) || 0;
    const wheelId = Number(body && body.WheelId) || 0;
    const ast = activityState(s, activityId);
    const w = coronaWheelState(activityId, ast, wheelId);
    const map = (body && body.BigReward) || {};
    Object.keys(map).forEach(function (k) { w.bigReward[String(Number(k))] = Number(map[k]) || 1; });
    store.save();
    return [
      { name: "SCActCoronaSetBigRewardResp", obj: { CfgId: activityId, WheelInfo: coronaWheelObj(wheelId, w) } },
      activityInfoPush(s, activityId)
    ].filter(Boolean);
  },

  CSActCoronaResetReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.CfgId) || 0;
    const wheelId = Number(body && body.WheelId) || 0;
    const ast = activityState(s, activityId);
    const w = coronaWheelState(activityId, ast, wheelId);
    w.leftItem = coronaDefaultLeft(wheelId);
    w.historyReward = {};
    w.totalDrawCount = 0;
    store.save();
    return [
      { name: "SCActCoronaResetResp", obj: { CfgId: activityId, WheelInfo: coronaWheelObj(wheelId, w) } },
      activityInfoPush(s, activityId)
    ].filter(Boolean);
  },

  CSActCoronaDailyRewardV2Req: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || Number(body && body.CfgId) || 0;
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const rows = (config.rawTable("act_corona_tbcoronadailyreward") || []).filter(function (r) {
      return Number(r.activity_id) === activityId;
    });
    const items = [];
    const daily = Number(d.dailyScore) || 0;
    const claimed = Array.isArray(d.dailyClaimed) ? d.dailyClaimed : [];
    const row = rows[0];
    if (row && Array.isArray(row.reward_id)) {
      row.reward_id.forEach(function (p) {
        const threshold = Number(p[0]) || 0;
        if (daily >= threshold && claimed.indexOf(threshold) < 0) {
          addRewardPairs(s, p[1], items);
          claimed.push(threshold);
        }
      });
    }
    d.dailyClaimed = claimed;
    if (claimed.length >= 1) d.dailyRewardTaken = 1;
    if (items.length) store.save();
    const out = [{ name: "SCActCoronaDailyRewardV2Resp", obj: { ActivityId: activityId, Items: items } }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  CSActCoronaGetHistoryInfoReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.CfgId) || 0;
    const ast = activityState(s, activityId);
    const row = coronaRow(activityId);
    const hist = [];
    (row && Array.isArray(row.wheel_ids) ? row.wheel_ids : []).forEach(function (wid) {
      const w = coronaWheelState(activityId, ast, wid);
      const rewards = {};
      Object.keys(w.historyReward || {}).forEach(function (k) { rewards[Number(k)] = Number(w.historyReward[k]) || 0; });
      hist.push({ WheelId: Number(wid), TotalDrawCount: Number(w.totalDrawCount) || 0, HistoryReward: rewards });
    });
    return [{ name: "SCActCoronaGetHistoryInfoResp", obj: { CfgId: activityId, History: hist } }];
  },

  // ---- 金字塔抽奖 ----
  CSActPyramidDraw: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const count = Math.max(1, Math.min(10, Number(body && body.Count) || 1));
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const row = pyramidRow(activityId);
    const results = [];
    const items = [];
    if (row) {
      const costItem = Array.isArray(row.cost_item) ? Number(row.cost_item[0]) : 0;
      const costNum = Array.isArray(row.cost_item) ? Math.max(1, Number(row.cost_item[1]) || 1) : 0;
      const canPay = costItem > 0 ? consumeItems(s, costItem, costNum * (d.freeDailyUsed ? count : Math.max(0, count - 1))) : true;
      if (canPay) {
        if (!d.freeDailyUsed) d.freeDailyUsed = true;
        const round = Number(d.currentRound) || 1;
        const levelRows = (config.rawTable("act_pyramid_tblevelreward") || []).filter(function (r) {
          return Number(r.activity_id) === activityId && Number(r.round) === round;
        });
        for (let i = 0; i < count; i++) {
          const lv = Number(d.currentLevel) || 1;
          const lr = levelRows.find(function (r) { return Number(r.level) === lv; }) || levelRows[0];
          let rewards = [];
          if (lr) {
            rewards = addRewardPairs(s, lr.reward_id || [], items);
          }
          const lvChange = lr && Array.isArray(lr.level_random)
            ? (pickWeighted(lr.level_random.map(function (w, idx) { return { w: w, idx: idx }; }), function (x) { return x.w; }) || {}).idx - 1
            : 0;
          d.currentLevel = Math.max(1, Math.min(levelRows.length || 1, lv + (Number(lvChange) || 0)));
          d.totalDrawCount = (Number(d.totalDrawCount) || 0) + 1;
          d.currentRoundDrawCount = (Number(d.currentRoundDrawCount) || 0) + 1;
          d.dailyDrawCount = (Number(d.dailyDrawCount) || 0) + 1;
          if (!d.roundDrawCounts) d.roundDrawCounts = {};
          d.roundDrawCounts[String(round)] = (Number(d.roundDrawCounts[String(round)]) || 0) + 1;
          results.push({
            Rewards: rewards,
            LevelChange: lvChange,
            Level: Number(d.currentLevel) || 1,
            RewardIdx: lr ? Number(lr.box_id) || 0 : 0
          });
        }
        if (!Array.isArray(d.history)) d.history = [];
        d.history.push({ round: round, rewards: items.slice() });
        if (d.history.length > 20) d.history = d.history.slice(-20);
        store.save();
      }
    }
    const out = [{ name: "SCActPyramidDraw", obj: { Results: results } }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  CSActPyramidSelectBigReward: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const ast = activityState(s, activityId);
    const d = astData(ast);
    d.selectBigRewardId = Number(body && body.BigRewardId) || 0;
    if (body && Number(body.DefaultBigRewardId) > 0) d.defaultSelectBigRewardId = Number(body.DefaultBigRewardId);
    store.save();
    return [
      { name: "SCActPyramidSelectBigReward", obj: {} },
      activityInfoPush(s, activityId)
    ].filter(Boolean);
  },

  CSActPyramidMarkRead: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const ast = activityState(s, activityId);
    astData(ast).historyRead = true;
    store.save();
    return [{ name: "SCActPyramidMarkRead", obj: {} }, activityInfoPush(s, activityId)].filter(Boolean);
  },

  // ---- 钓鱼 ----
  CSFishingDrawReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const mapId = Number(body && body.MapId) || 0;
    const count = Math.max(1, Math.min(10, Number(body && body.Count) || 1));
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const setRow = fishingSetRow(activityId);
    const useMap = mapId || Number(d.mapId) || 1;
    const fish = [];
    const items = [];
    if (setRow) {
      const useItem = Number(setRow.use) || 0;
      const maps = Array.isArray(setRow.map) ? setRow.map.map(Number) : [];
      const okMap = !maps.length || maps.indexOf(useMap) >= 0;
      const paid = useItem > 0 ? consumeItems(s, useItem, count) : true;
      if (okMap && paid) {
        const bookRows = (config.rawTable("act_fishing_tbactfishingbook") || []).filter(function (r) {
          return Number(r.mapid) === useMap;
        });
        const mapRow = (config.rawTable("act_fishing_tbactfishingmap") || []).find(function (r) { return Number(r.mapid) === useMap; }) || {};
        if (!d.book || typeof d.book !== "object") d.book = {};
        if (!Array.isArray(d.draws)) d.draws = [];
        const drawFish = [];
        for (let i = 0; i < count; i++) {
          const cfg = pickWeighted(bookRows, function (r) {
            return Array.isArray(r.weight) ? Math.max(1, Number(r.weight[0]) + ((Number(r.weight[1]) - Number(r.weight[0])) / 2)) : 1;
          });
          if (!cfg) continue;
          const fishId = Number(cfg.id);
          const wArr = Array.isArray(cfg.weight) ? cfg.weight.map(Number) : [1, 1];
          const weight = Math.max(1, Math.round(wArr[0] + Math.random() * Math.max(0, (wArr[1] || wArr[0]) - wArr[0])));
          const rewards = addRewardPairs(s, mapRow.reward || [], items);
          const prev = d.book[String(fishId)] || { maxWeight: 0, rewarded: false };
          const isNewRecord = weight > (Number(prev.maxWeight) || 0);
          const isNewFish = !(Number(prev.maxWeight) > 0);
          d.book[String(fishId)] = { maxWeight: Math.max(Number(prev.maxWeight) || 0, weight), rewarded: !!prev.rewarded };
          const fr = { FishId: fishId, Weight: weight, Rewards: rewards, IsNewRecord: isNewRecord, IsNewFish: isNewFish };
          fish.push(fr);
          drawFish.push({ fishId: fishId, weight: weight, rewards: rewards });
        }
        d.draws.push({ time: Date.now(), fish: drawFish });
        if (d.draws.length > 30) d.draws = d.draws.slice(-30);
        d.totalDrawCnt = (Number(d.totalDrawCnt) || 0) + fish.length;
        d.mapId = useMap;
        store.save();
      }
    }
    const out = [{
      name: "SCFishingDrawResp",
      obj: { ActivityId: activityId, MapId: useMap, Count: count, Fish: fish }
    }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  CSFishingMapChangeReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const mapId = Number(body && body.MapId) || 1;
    const ast = activityState(s, activityId);
    astData(ast).mapId = mapId;
    store.save();
    return [
      { name: "SCFishingMapChangeResp", obj: { ActivityId: activityId, MapId: mapId } },
      activityInfoPush(s, activityId)
    ].filter(Boolean);
  },

  CSFishingBookRewardReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const mapId = Number(body && body.MapId) || 1;
    const fishId = Number(body && body.FishId) || 0;
    const type = Number(body && body.Type) || 1;
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const items = [];
    const entry = d.book && d.book[String(fishId)];
    if (entry && Number(entry.maxWeight) > 0 && !entry.rewarded) {
      const mapRow = (config.rawTable("act_fishing_tbactfishingmap") || []).find(function (r) { return Number(r.mapid) === mapId; }) || {};
      const pairs = type === 2 ? (mapRow.reward2 || mapRow.reward1 || []) : (mapRow.reward1 || mapRow.reward || []);
      addRewardPairs(s, pairs, items);
      entry.rewarded = true;
      store.save();
    }
    const out = [{ name: "SCFishingBookRewardResp", obj: {} }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  // ---- 灵蛋（Eggs） ----
  CSActEggsChooseEggReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const eggId = Number(body && body.EggId) || 0;
    const ast = activityState(s, activityId);
    const row = eggsRow(activityId);
    const typeIds = eggsTypeRowsFor(activityId).map(function (r) { return Number(r.eggs_id); }).filter(function (id) { return id > 0; });
    const rowAllowed = row && Array.isArray(row.choose_egg) ? row.choose_egg.map(Number) : [];
    const allowed = rowAllowed.length ? rowAllowed : typeIds;
    const typeOk = !typeIds.length || typeIds.indexOf(eggId) >= 0;
    if (eggId > 0 && typeOk && (!allowed.length || allowed.indexOf(eggId) >= 0)) {
      astData(ast).chosenBeastId = eggId;
      store.save();
    }
    return [
      { name: "SCActEggsChooseEggResp", obj: { ActivityId: activityId, EggId: eggId } },
      activityInfoPush(s, activityId)
    ].filter(Boolean);
  },

  CSActEggsHatchOneReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const row = eggsRow(activityId);
    const items = [];
    let record = null;
    const now = Date.now();
    const chosenEgg = Number(d.chosenBeastId) || 0;
    const typeIds = eggsTypeRowsFor(activityId).map(function (r) { return Number(r.eggs_id); }).filter(function (id) { return id > 0; });
    const chooseAllowed = row && Array.isArray(row.choose_egg) ? row.choose_egg.map(Number) : [];
    const eggValid = chosenEgg > 0 &&
      (!typeIds.length || typeIds.indexOf(chosenEgg) >= 0) &&
      (!chooseAllowed.length || chooseAllowed.indexOf(chosenEgg) >= 0);
    if (row && eggValid) {
      const costItem = Array.isArray(row.cost_item) ? Number(row.cost_item[0]) : 0;
      const costNum = Array.isArray(row.cost_item) ? Math.max(1, Number(row.cost_item[1]) || 1) : 1;
      const freeDay = todayKey(now);
      let paid = true;
      if (d.freeDay !== freeDay) { d.freeDay = freeDay; d.freeUsed = 0; }
      if ((Number(d.freeUsed) || 0) < 1) {
        d.freeUsed = (Number(d.freeUsed) || 0) + 1;
      } else {
        paid = costItem > 0 ? consumeItems(s, costItem, costNum) : true;
      }
      if (paid) {
        const rewardRows = eggsRewardRowsFor(activityId);
        const nestRows = eggsNestRowsFor(activityId);
        let nestLevel = Math.max(1, Math.round(combatFiniteNum(d.nestLevel, 1)));
        if (nestRows.length && !nestRows.some(function (r) { return Number(r.level) === nestLevel; })) {
          nestLevel = Number(nestRows[0].level) || 1;
        }
        d.nestLevel = nestLevel;
        if (!(Number(d.nestMultiplier) > 0)) d.nestMultiplier = 1;
        const nestRow = nestRows.find(function (r) { return Number(r.level) === nestLevel; }) || null;
        if (!d.pityCounters || typeof d.pityCounters !== "object") d.pityCounters = {};
        if (!d.levelHitCounts || typeof d.levelHitCounts !== "object") d.levelHitCounts = {};
        if (!d.levelActualRewards || typeof d.levelActualRewards !== "object") d.levelActualRewards = {};
        // 累计硬保底计数；达到 hard_pity 的档位优先命中（同时达标取最高档）。
        let forced = null;
        rewardRows.forEach(function (r) {
          const pity = Math.max(0, Math.round(combatFiniteNum(r.hard_pity, 0)));
          if (pity <= 0) return;
          const key = String(Number(r.level) || 1);
          d.pityCounters[key] = Math.max(0, Math.round(combatFiniteNum(d.pityCounters[key], 0))) + 1;
          if (d.pityCounters[key] >= pity) {
            if (!forced || Number(r.level) > Number(forced.level)) forced = r;
          }
        });
        const hit = forced || pickWeighted(rewardRows, function (r) {
          return eggsRewardWeight(r, nestRow, nestLevel);
        }) || rewardRows[0] || null;
        if (hit) {
          const hitLevel = Math.max(1, Math.round(combatFiniteNum(hit.level, 1)));
          rewardRows.forEach(function (r) {
            const pity = Math.max(0, Math.round(combatFiniteNum(r.hard_pity, 0)));
            if (pity > 0 && Number(r.level) <= hitLevel) d.pityCounters[String(Number(r.level) || 1)] = 0;
          });
          const hitKey = String(hitLevel);
          d.levelHitCounts[hitKey] = Math.max(0, Math.round(combatFiniteNum(d.levelHitCounts[hitKey], 0))) + 1;
          addRewardPairs(s, hit.reward_id || [], items);
          if (items.length) {
            const prevList = Array.isArray(d.levelActualRewards[hitKey]) ? d.levelActualRewards[hitKey].slice(-49) : [];
            items.forEach(function (it) { prevList.push({ ItemId: it.ItemId, ItemNum: it.ItemNum }); });
            d.levelActualRewards[hitKey] = prevList.slice(-100);
          }
          d.totalHatchCount = Math.max(0, Math.round(combatFiniteNum(d.totalHatchCount, 0))) + 1;
          d.points = Math.max(0, Math.round(combatFiniteNum(d.points, 0))) + 10;
          d.dailyPoints = Math.max(0, Math.round(combatFiniteNum(d.dailyPoints, 0))) + 10;
          d.basketCount = Math.max(0, Math.round(combatFiniteNum(d.basketCount, 0))) + 1;
          if (!Array.isArray(d.grid)) d.grid = [];
          d.grid.push(chosenEgg);
          // 灵巢进阶：按 level_times + level_times_increase 累计次数，达标后按
          // level_up_random[1] 的百分比概率升阶，并同步 nestMultiplier。
          if (nestRows.length) {
            if (nestLevel < Number(nestRows[nestRows.length - 1].level)) {
              d.nestHatchCount = Math.max(0, Math.round(combatFiniteNum(d.nestHatchCount, 0))) + 1;
              const need = Math.max(1, Math.round(combatFiniteNum(nestRow && nestRow.level_times, 1) +
                combatFiniteNum(nestRow && nestRow.level_times_increase, 0)));
              if (d.nestHatchCount >= need) {
                const rnd = nestRow && Array.isArray(nestRow.level_up_random) ? nestRow.level_up_random : [0, 100];
                const upChance = Math.max(0, Math.min(100, combatFiniteNum(rnd[1], 100)));
                if (upChance >= 100 || Math.random() * 100 < upChance) {
                  const nextRow = nestRows.find(function (r) { return Number(r.level) === nestLevel + 1; });
                  if (nextRow) {
                    nestLevel = Number(nextRow.level) || nestLevel;
                    d.nestLevel = nestLevel;
                  }
                }
                d.nestHatchCount = 0;
              }
            } else {
              d.nestHatchCount = Math.max(0, Math.round(combatFiniteNum(d.nestHatchCount, 0))) + 1;
            }
            const curNest = nestRows.find(function (r) { return Number(r.level) === nestLevel; }) || nestRows[0];
            d.nestLevel = nestLevel;
            d.nestMultiplier = Math.max(1, Math.round(combatFiniteNum(curNest && curNest.level_times, 1) +
              combatFiniteNum(curNest && curNest.level_times_increase, 0)));
          }
          record = {
            FilledEggs: [chosenEgg],
            FilledPositions: [Math.max(0, d.grid.length - 1)],
            DestinyHitCount: hitLevel >= 3 ? 1 : 0,
            DestinyRewards: hitLevel >= 3 ? items.map(function (it) { return { ItemId: it.ItemId, ItemNum: it.ItemNum }; }) : [],
            Steps: [],
            TotalRewards: items,
            TimestampMs: now
          };
          store.save();
        }
      }
    }
    const out = [{
      name: "SCActEggsHatchOneResp",
      obj: { ActivityId: activityId, Record: record || {}, FinalGrid: Array.isArray(d.grid) ? d.grid : [] }
    }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  CSActEggsCollectBasketReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const basketCount = Math.max(0, Number(d.basketCount) || 0);
    const rewards = [];
    if (basketCount > 0) {
      const rewardRows = (config.rawTable("act_eggs_tbeggsreward") || []).filter(function (r) {
        return Number(r.activity_id) === activityId;
      });
      const nestLevel = Math.max(1, Number(d.nestLevel) || 1);
      const row = rewardRows.find(function (r) { return Number(r.level) === nestLevel; }) ||
        rewardRows.find(function (r) { return Number(r.level) === 1; }) || rewardRows[0] || null;
      const eggRow = eggsRow(activityId);
      const giftIds = eggRow && Array.isArray(eggRow.gift_item) ? eggRow.gift_item.map(Number) : [];
      const multiplier = Math.max(1, Number(d.nestMultiplier) || 1);
      const merged = {};
      if (row) {
        const basePairs = config.pairsToItems(row.reward_id || []);
        const cap = Math.min(basketCount, 50);
        for (let i = 0; i < cap; i++) {
          basePairs.forEach(function (it) {
            const mult = giftIds.indexOf(Number(it.ItemId)) >= 0 ? multiplier : 1;
            const cnt = Math.max(1, Number(it.ItemNum) || 1) * mult;
            merged[it.ItemId] = (Number(merged[it.ItemId]) || 0) + cnt;
          });
        }
      }
      Object.keys(merged).forEach(function (k) {
        const itemId = Number(k) || 0;
        const itemNum = Number(merged[k]) || 0;
        if (itemId > 0 && itemNum > 0) {
          addItem(s, itemId, itemNum);
          rewards.push({ ItemId: itemId, ItemNum: itemNum });
        }
      });
      d.basketCount = 0;
      if (rewards.length) {
        if (!d.rewardHistoryUnread || typeof d.rewardHistoryUnread !== "object") d.rewardHistoryUnread = {};
        rewards.forEach(function (it) {
          d.rewardHistoryUnread[String(it.ItemId)] = (Number(d.rewardHistoryUnread[String(it.ItemId)]) || 0) + it.ItemNum;
        });
      }
      store.save();
    }
    const out = [
      { name: "SCActEggsCollectBasketResp", obj: { ActivityId: activityId, Rewards: rewards } },
      activityInfoPush(s, activityId)
    ].filter(Boolean);
    if (rewards.length) out.push(itemListPush(s));
    return out;
  },

  CSActEggsOpenBoxReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const boxId = Number(body && body.BoxId) || 0;
    const reqCount = Math.max(1, Number(body && body.Count) || 0);
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const items = [];
    if (!d.boxInventory) d.boxInventory = {};
    const have = Number(d.boxInventory[String(boxId)]) || 0;
    const openCnt = Math.min(reqCount, have);
    if (boxId > 0 && openCnt > 0) {
      d.boxInventory[String(boxId)] = have - openCnt;
      const rewardRows = (config.rawTable("act_eggs_tbeggsreward") || []).filter(function (r) {
        return Number(r.activity_id) === activityId;
      });
      const hit = rewardRows.find(function (r) { return Number(r.box_id) === boxId; }) || rewardRows[0];
      for (let i = 0; i < openCnt; i++) {
        if (hit) addRewardPairs(s, hit.reward_id || [], items);
      }
      if (!d.boxOpenedCounts) d.boxOpenedCounts = {};
      d.boxOpenedCounts[String(boxId)] = (Number(d.boxOpenedCounts[String(boxId)]) || 0) + openCnt;
      store.save();
    }
    const out = [{
      name: "SCActEggsOpenBoxResp",
      obj: { ActivityId: activityId, TotalRewards: items }
    }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  CSActEggsDailyRewardReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const day = Number(body && body.Day) || 0;
    const pointTier = Number(body && body.PointTier) || 0;
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const items = [];
    const rows = (config.rawTable("act_eggs_tbeggsdailyreward") || []).filter(function (r) {
      return Number(r.activity_id) === activityId;
    });
    const row = day > 0 ? rows.find(function (r) { return Number(r.day) === day; }) : rows[0];
    const pts = Number(d.dailyPoints) || 0;
    if (!Array.isArray(d.dailyClaimed)) d.dailyClaimed = [];
    if (row && Array.isArray(row.reward_id)) {
      row.reward_id.forEach(function (p) {
        const threshold = Number(p[0]) || 0;
        const key = "d" + (day || row.day || 1) + ":" + threshold;
        if ((pointTier === 0 || pointTier === threshold) && pts >= threshold && d.dailyClaimed.indexOf(key) < 0) {
          addRewardPairs(s, p[1], items);
          d.dailyClaimed.push(key);
        }
      });
      if (items.length) d.dailyRewardClaimed = 1;
    }
    if (items.length) store.save();
    const out = [{ name: "SCActEggsDailyRewardResp", obj: { ActivityId: activityId, Rewards: items } }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  // ---- 探宝（TanBao） ----
  CSActTanBaoOpenBox1: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const boxIdx = Number(body && body.BoxIdx) || 0;
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const row = tanbaoRow(activityId);
    const items = [];
    let bean = null;
    if (row) {
      const openCnt = Number(d.totalOpenCnt) || 0;
      const needItem = Number(row.need_item) || 0;
      const needNums = Array.isArray(row.need_item_num) ? row.need_item_num.map(Number) : [1];
      const costNum = needNums[Math.min(openCnt, needNums.length - 1)] || 1;
      if (needItem > 0 && consumeItems(s, needItem, costNum)) {
        d.costItemCnt = (Number(d.costItemCnt) || 0) + costNum;
        const wish = config.pairsToItems(row.wish_reward || []);
        if (boxIdx === 0 && wish.length) {
          const pick = wish[Number(d.selectWishRewardIdx) || 0] || wish[0];
          addItem(s, pick.ItemId, pick.ItemNum);
          items.push({ ItemId: pick.ItemId, ItemNum: pick.ItemNum });
          bean = { Rate: 100, Rewards: items.slice(), TanBaoType: 2, BoxIdx: 0 };
        } else {
          const groupRows = (config.rawTable("acttanbao_tbtanbaogroup") || []).filter(function (g) {
            return Number(g.groupid) === Number(row.normal_reward_group);
          });
          const pickRow = pickWeighted(groupRows, function (g) { return Number(g.possibility_rights) || 1; });
          const grant = pickRow ? config.pairsToItems(pickRow.item) : [];
          grant.forEach(function (it) {
            addItem(s, it.ItemId, it.ItemNum);
            items.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
          });
          bean = { Rate: 0, Rewards: items.slice(), TanBaoType: 1, BoxIdx: boxIdx };
        }
        d.totalOpenCnt = openCnt + 1;
        if (!Array.isArray(d.openedBoxRewards)) d.openedBoxRewards = [];
        if (bean) d.openedBoxRewards.push(bean);
        if (d.openedBoxRewards.length > 100) d.openedBoxRewards = d.openedBoxRewards.slice(-100);
        store.save();
      }
    }
    const out = [{ name: "SCActTanBaoOpenBox1", obj: {} }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  CSActTanBaoSelectBigReward: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const idx = Math.max(0, Number(body && body.BigRewardIdx) || 0);
    const ast = activityState(s, activityId);
    astData(ast).selectWishRewardIdx = idx;
    store.save();
    return [
      { name: "SCActTanBaoSelectBigReward", obj: {} },
      activityInfoPush(s, activityId)
    ].filter(Boolean);
  },

  CSActTanBaoReset1: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const row = tanbaoRow(activityId);
    const res = row && Array.isArray(row.reset) ? row.reset : [];
    const resetItem = Number(res[0]) || 0;
    const resetCost = Number(res[1]) || 0;
    if (resetItem > 0 && resetCost > 0 && consumeItems(s, resetItem, resetCost)) {
      d.totalOpenCnt = 0;
      d.costItemCnt = 0;
      d.openedBoxRewards = [];
      store.save();
    }
    return [
      { name: "SCActTanBaoReset1", obj: {} },
      itemListPush(s),
      activityInfoPush(s, activityId)
    ].filter(Boolean);
  },

  CSActTanBaoTakeTaskReward: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    const ids = Array.isArray(body && body.CfgIds) ? body.CfgIds.map(Number) : [];
    const ast = activityState(s, activityId);
    const d = astData(ast);
    const progress = Number(d.costItemCnt) || 0;
    const rows = (config.rawTable("acttanbao_tbtanbaotask") || []).filter(function (r) {
      return Number(r.act_id) === activityId && ids.indexOf(Number(r.id)) >= 0;
    });
    const items = [];
    rows.forEach(function (r) {
      const rid = Number(r.id) || 0;
      if (!rid || ast.rewarded.indexOf(rid) >= 0) return;
      const costPairs = config.pairsToItems(r.cost_item || []);
      const need = costPairs.length ? (Number(costPairs[0].ItemNum) || 0) : 0;
      if (progress < need) return;
      if (addRewardPairs(s, r.reward || [], items).length) ast.rewarded.push(rid);
    });
    if (items.length) store.save();
    const out = [{ name: "SCActTanBaoTakeTaskReward", obj: {} }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, activityId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  CSActivityQueryLotteryInfoReq: function (ctx, body) {
    const activityId = Number(body && body.ActivityId) || 0;
    return [{
      name: "SCActivityQueryLotteryInfoResp",
      obj: {
        ActivityId: activityId,
        DailyInfos: [{ TodayZeroTime: Math.floor(new Date().setHours(0, 0, 0, 0) / 1000), LotteryNumber: [], Winners: [] }]
      }
    }];
  },

  CSQuerySelfActivityRankInfoReq: function (ctx, body) {
    const s = store.get();
    const rankId = Number(body && (body.RankId || body.rankId)) || 0;
    const rows = activityRankLadder(s, rankId, 10);
    const self = rows.find(function (r) { return r.Player.RoleID === s.player.roleId; });
    return [{
      name: "SCQuerySelfActivityRankInfoResp",
      obj: { Rank: self ? self.Rank : 0, Score: self ? self.ExtraVal : 0 }
    }];
  },

  CSGetBpActivityRewardReq: function (ctx, body) {
    const s = store.get();
    const bpId = Number(body && body.BattlePassId) || 10101;
    const rows = config.battlePassRows(bpId);
    const bp = battlePassState(s);
    const exp = Number(bp.exp) || 0;
    const ast = activityState(s, bpId);
    const paid = Number(astData(ast).paid) === 1 ||
      activityCommodityIds(s, bpId, 32, ast).length > 0;
    const items = [];
    let rewardId = 0;
    const next = rows.find(function (r) {
      if (Number(r.exp) > exp || bp.claimed.indexOf(Number(r.id)) >= 0) return false;
      const fr = config.pairsToItems(r.free_reward || []);
      const pr = config.pairsToItems(r.pay_reward1 || []);
      return fr.length > 0 || (paid && pr.length > 0);
    });
    if (next) {
      config.pairsToItems(next.free_reward || []).forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        items.push(it);
      });
      if (paid) {
        config.pairsToItems(next.pay_reward1 || []).forEach(function (it) {
          addItem(s, it.ItemId, it.ItemNum);
          items.push(it);
        });
      }
      bp.claimed.push(Number(next.id));
      rewardId = Number(next.id);
      store.save();
    }
    const out = [{ name: "SCGetBpActivityRewardResp", obj: { BattlePassId: bpId, taskId: 0, RewardId: rewardId, Items: items } }];
    if (items.length) out.push(itemListPush(s));
    const infoPush = activityInfoPush(s, bpId);
    if (infoPush) out.push(infoPush);
    return out;
  },

  CSQueryActivityRankList: function (ctx, body) {
    const s = store.get();
    const rankId = Number(body && body.RankId) || 0;
    const rows = activityRankLadder(s, rankId, 10);
    const self = rows.find(function (r) { return r.Player.RoleID === s.player.roleId; });
    return [{ name: "SCQueryActivityRankList", obj: { RankId: rankId, infos: rows, selfInfo: self || {} } }];
  },

  CSCPSQueryRewardInfo: function (ctx, body) {
    return [{ name: "SCCPSQueryRewardInfo", obj: { RewardedCfgIds: [], RewardedTimes: [] } }];
  },

  CSZcdsRewardTake: function (ctx, body) {
    const s = store.get();
    const levelId = Number(body && body.LevelId) || 0;
    const row = (config.table("zcds_tbmonsterzc") || []).find(function (r) { return Number(r.id) === levelId; }) || null;
    if (!Array.isArray(s.zcdsTaken)) s.zcdsTaken = [];
    if (!row) {
      return [{
        name: "SCZcdsRewardTake",
        obj: { Error: 1, LevelId: levelId, TakenLevels: s.zcdsTaken.slice(), RewardList: [] }
      }];
    }
    if (s.zcdsTaken.indexOf(levelId) >= 0) {
      return [{
        name: "SCZcdsRewardTake",
        obj: { Error: 2, LevelId: levelId, TakenLevels: s.zcdsTaken.slice(), RewardList: [] }
      }];
    }
    // Honour the unlock condition (system unlock 1201+ maps to role realm).
    const unlockId = Number(row.unlock) || 0;
    let locked = false;
    if (unlockId > 0) {
      const u = config.systemUnlock(unlockId);
      if (u) {
        const prog = Math.max(Number(s.player.realm) || 1, buildingLevel(s, 1001) || 1);
        const reqs = Array.isArray(u.unlock_require) ? u.unlock_require : [];
        const params = Array.isArray(u.unlock_require_param) ? u.unlock_require_param : [];
        for (let i = 0; i < reqs.length; i++) {
          if (Number(reqs[i]) === 8 && Number(params[i]) > prog) locked = true;
          if (Number(reqs[i]) === 1 && Number(params[i]) > (Number(s.player.level) || 1)) locked = true;
        }
      }
    }
    if (locked) {
      return [{
        name: "SCZcdsRewardTake",
        obj: { Error: 3, LevelId: levelId, TakenLevels: s.zcdsTaken.slice(), RewardList: [] }
      }];
    }
    const rewards = config.rewardItems(Number(row.reward) || 0);
    rewards.forEach(function (it) { addItem(s, it.ItemId, it.ItemNum); });
    s.zcdsTaken.push(levelId);
    evaluateTasks(s);
    store.save();
    const out = [{
      name: "SCZcdsRewardTake",
      obj: { Error: 0, LevelId: levelId, TakenLevels: s.zcdsTaken.slice(), RewardList: rewards }
    }];
    if (rewards.length) out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    return out;
  },

  CSGetRecentRechargeOrderReq: function (ctx, body) {
    const s = store.get();
    const r = rechargeState(s, Date.now());
    const ids = {};
    const v2 = {};
    Object.keys(r.recentOrders || {}).forEach(function (oid) {
      const rec = r.recentOrders[oid] || {};
      const pay = Number(rec.PayNumber) || 1;
      ids[oid] = pay;
      v2[oid] = { PayNumber: pay, PayType: String(rec.PayType || "LOCAL") };
    });
    return [{ name: "SCGetRecentRechargeOrderResp", obj: { PlatformOrderIds: ids, PlatformOrderIdsV2: v2 } }];
  },

  CSRemoveRecentRechargeOrderReq: function (ctx, body) {
    const s = store.get();
    const r = rechargeState(s, Date.now());
    const list = Array.isArray(body && body.PlatformOrderIds) ? body.PlatformOrderIds.map(String) : [];
    list.forEach(function (oid) { delete r.recentOrders[oid]; });
    if (list.length) store.save();
    return [{ name: "SCRemoveRecentRechargeOrderResp", obj: { PlatformOrderIds: list } }];
  },

  CSGetRechargeCounter: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCRechargeCounter", obj: rechargeCounterObj(s) }];
  },

  CSGetFirstRechargeStatus: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCGetFirstRechargeStatus", obj: { FirstRecharge: firstRechargeStatusList(s) } }];
  },

  CSGetFirstRechargeReward: function (ctx, body) {
    const s = store.get();
    const b = body || {};
    const prodId = String(b.ProdId || "");
    const res = firstRechargeClaim(s, prodId, Number(b.RewardType) || 0, Number(b.RewardId) || 0);
    if (res.ok) store.save();
    const out = [{
      name: "SCGetFirstRechargeReward",
      obj: {
        ProdId: prodId,
        RewardId: Number(b.RewardId) || 0,
        Items: res.items || [],
        FirstRecharge: firstRechargeStatusList(s),
        RewardType: Number(b.RewardType) || 0
      }
    }];
    if (res.items && res.items.length) out.push(itemListPush(s));
    return out;
  },

  CSGMRecharge: function (ctx, body) {
    const s = store.get();
    const b = body || {};
    const commodityId = Number(b.CommodityId) || 0;
    let gift = commodityId > 0 ? config.gift(commodityId) : null;
    if (!gift) gift = giftByBuyTypeParam(b.GoodsID);
    if (!gift || Number(gift.buy_type) !== 1) {
      return [{ name: "SCGMRecharge", obj: { ErrCode: 1 } }];
    }
    const res = grantRechargeGift(s, gift, 1, { respectLimit: true, payType: "LOCAL" });
    if (!res.ok) return [{ name: "SCGMRecharge", obj: { ErrCode: res.err || 2 } }];
    store.save();
    const out = [
      { name: "SCGMRecharge", obj: { ErrCode: 0 } },
      { name: "SCRechargeResp", obj: { ProdId: String(gift.id), Items: res.items || [], CommodityId: Number(gift.id) } },
      { name: "SCRechargeCounter", obj: rechargeCounterObj(s) },
      { name: "SCGetFirstRechargeStatus", obj: { FirstRecharge: firstRechargeStatusList(s) } }
    ];
    if (res.privilegeChanged || res.queuePrivilegeChanged) {
      out.push({ name: "SCPrivilegeCardInfoNotify", obj: social.privilegeNotify(s, String(gift.id)) });
    }
    if (res.queuePrivilegeChanged) {
      // 购买第二/第三建造队列礼包后立即下发更新后的 building_queue 属性，
      // 客户端 PropProtocol 收到后更新 PlayerData 并刷新队列弹窗，无需刷新页面。
      out.push({ name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } });
    }
    if ((res.items && res.items.length) || (res.scoreItems && res.scoreItems.length)) out.push(itemListPush(s));
    if (res.vipChanged) out.push({ name: "SCRoleInfoUpdate", obj: { Role: roleInfo(s.player, s) } });
    // Push refreshed activity info for activities this gift belongs to.
    const actRows = (config.table("activity_control_tbactivityopen") || []).filter(function (a) { return !a.delete; });
    const selectedIds = new Set(selectedActivityRows(s, Number(s.player && s.player.serverId) || 1).map(function (a) { return Number(a.activy_id); }));
    const fresh = [];
    const nowSec = Math.floor(Date.now() / 1000);
    actRows.forEach(function (a) {
      if (!selectedIds.has(Number(a.activy_id))) return;
      const ids = activityGiftIds(Number(a.activy_id), Number(a.act_type));
      if (ids.indexOf(Number(gift.id)) < 0) return;
      fresh.push(activityInfoObj(s, a, nowSec));
    });
    if (fresh.length) out.push({ name: "SCNotifyActivityInfo", obj: { Infos: fresh } });
    appendTaskChanges(s, out);
    return out;
  },

  CSBuildingInit: function (ctx, body) {
    const s = store.get();
    if (!s) return [];
    const added = seedMissingInitialBuildings(s, Date.now());
    const changed = evaluateTasks(s);
    if (added.length || changed.length) store.save();
    const out = [
      { name: "SCBuildingInit", obj: {} },
      { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  // ---- core post-login data (real persisted state) ----
  CSRoleInfoCR: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    return [{
      name: "SCRoleInfoResp",
      obj: { RoleId: p.roleId, ServerId: p.serverId, Name: p.name }
    }];
  },

  CSQueryRadarInfo: function (ctx, body) {
    const s = store.get();
    ensureRadar(s, Date.now());
    const changed = evaluateTasks(s);
    store.save();
    const out = [{ name: "SCQueryRadarInfo", obj: { RadarData: radarDataObj(s) } }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSAssignRadarTaskNode: function (ctx, body) {
    const s = store.get();
    const r = ensureRadar(s, Date.now());
    const ids = Array.isArray(body && body.TaskPersistIds) ? body.TaskPersistIds.map(Number) : [];
    r.tasks.forEach(function (t) {
      if (ids.indexOf(Number(t.persistId)) >= 0 && Number(t.status) <= 1) t.status = 2;
    });
    const changed = evaluateTasks(s);
    store.save();
    const out = [{ name: "SCAssignRadarTaskNode", obj: { RadarData: radarDataObj(s) } }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSTakeRadarTaskReward: function (ctx, body) {
    const s = store.get();
    const r = ensureRadar(s, Date.now());
    const ids = Array.isArray(body && body.TaskPersistIds) ? body.TaskPersistIds.map(Number) : [];
    const succTaskIds = [];
    const rewards = [];
    let firstTaskId = Number(body && body.Param) || 0;
    r.tasks.forEach(function (t) {
      if (Number(t.status) !== 2) return;
      if (ids.length && ids.indexOf(Number(t.persistId)) < 0) return;
      t.status = 3;
      if (!firstTaskId) firstTaskId = Number(t.taskId) || 0;
      succTaskIds.push(Number(t.taskId) || 0);
      const row = radarTaskRow(t.taskId);
      config.pairsToItems((row && row.reward) || []).forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        rewards.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
      });
      r.finishedTaskCnt = (Number(r.finishedTaskCnt) || 0) + 1;
      bumpCounter(s, "radar", 1);
      // Level progression: leida_tbleidalvl.need accumulates thresholds.
      const lvRows = config.table("leida_tbleidalvl") || [];
      const maxLv = lvRows.reduce(function (a, x) { return Math.max(a, Number(x.lvl) || 0); }, 1);
      while (Number(r.level) < maxLv) {
        const next = lvRows.find(function (x) { return Number(x.lvl) === Number(r.level) + 1; });
        const need = next ? (Number(next.need) || 0) : 0;
        if (need > 0 && Number(r.finishedTaskCnt) >= need) r.level = Number(r.level) + 1;
        else break;
      }
    });
    // remove claimed tasks and refill the list
    r.tasks = r.tasks.filter(function (t) { return Number(t.status) !== 3; });
    ensureRadar(s, Date.now());
    const changed = evaluateTasks(s);
    store.save();
    const out = [{
      name: "SCTakeRadarTaskReward",
      obj: {
        RadarData: radarDataObj(s),
        Rewards: rewards,
        Param: firstTaskId,
        SuccRewardTaskIds: succTaskIds
      }
    }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    return out;
  },

  CSMarkRadarTaskAsFinished: function (ctx, body) {
    const s = store.get();
    const r = ensureRadar(s, Date.now());
    const tid = Number(body && body.TaskId) || 0;
    r.tasks.forEach(function (t) {
      if (Number(t.taskId) === tid && Number(t.status) <= 1) t.status = 2;
    });
    store.save();
    return [{ name: "SCMarkRadarTaskAsFinished", obj: {} }];
  },

  CSMarkRadarTaskAsDoing: function (ctx, body) {
    const s = store.get();
    const r = ensureRadar(s, Date.now());
    const tid = Number(body && body.TaskId) || 0;
    r.tasks.forEach(function (t) {
      if (Number(t.taskId) === tid && Number(t.status) <= 1) t.status = 2;
    });
    evaluateTasks(s);
    store.save();
    return [{ name: "SCMarkRadarTaskAsDoing", obj: {} }, { name: "SCQueryRadarInfo", obj: { RadarData: radarDataObj(s) } }];
  },

  CSMarkRadarTaskAsFinishedByPid: function (ctx, body) {
    const s = store.get();
    const r = ensureRadar(s, Date.now());
    const pid = Number(body && body.TaskPersistId) || 0;
    r.tasks.forEach(function (t) {
      if (Number(t.persistId) === pid && Number(t.status) <= 1) t.status = 2;
    });
    store.save();
    return [{ name: "SCMarkRadarTaskAsFinishedByPid", obj: {} }];
  },

  CSFinishRadarTaskByEnergy: function (ctx, body) {
    const s = store.get();
    const r = ensureRadar(s, Date.now());
    const ids = Array.isArray(body && body.TaskPersistIds) ? body.TaskPersistIds.map(Number) : [];
    r.tasks.forEach(function (t) {
      if (ids.indexOf(Number(t.persistId)) >= 0 && Number(t.status) <= 1) t.status = 2;
    });
    store.save();
    return [{ name: "SCAssignRadarTaskNode", obj: { RadarData: radarDataObj(s) } }];
  },

  CSQuerySlgRoleInfo: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    const slg = ensureSlg(s);
    const hp = slgCityHpState(s);
    advanceArmies(s, Date.now());
    return [{
      name: "SCQuerySlgRoleInfo",
      obj: {
        SlgRoleInfo: {
          ResLimitDayResetMap: {},
          ResLimitWeekResetMap: {},
          RoleBuffInfos: [],
          RoleCityHPLeft: hp.hp,
          LastRecoverHpTsMillis: hp.lastRecoverHpTs,
          BurnStateEndTsMillis: hp.burningEnd,
          RoleCityX: slg.homeX,
          RoleCityY: slg.homeY,
          ThroneScore: 0,
          ThroneScoreRewardTakeList: [],
          CrossThroneScoreRewardTakeList: [],
          CrossThroneScore: 0,
          Vwid: slg.worldId || 1
        }
      }
    }];
  },

  // ---- world map (出城) ----
  CSEnterMapReq: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    const size = config.slgMapSize(2);
    // Apply a valid entry coordinate BEFORE the node set is lazily generated,
    // so a new character's nodes are centred around where they actually enter.
    const rawSlg = s.slg || (s.slg = { worldId: 1, seasonId: 1, x: 15, y: 15, hp: 100, homeX: 15, homeY: 15 });
    const bx = body && Number(body.X);
    const by = body && Number(body.Y);
    const validX = Number.isFinite(bx) && bx >= 1 && bx <= size.width - 1;
    const validY = Number.isFinite(by) && by >= 1 && by <= size.height - 1;
    const noNodesYet = !Array.isArray(rawSlg.nodes) || rawSlg.nodes.length === 0;
    if (validX && noNodesYet) rawSlg.x = bx;
    if (validY && noNodesYet) rawSlg.y = by;
    const slg = ensureSlg(s);
    const now = Date.now();
    const out = advanceArmies(s, now);
    if (validX) slg.x = bx;
    if (validY) slg.y = by;
    // ensureSlg() may have already (lazily) generated the node set around the
    // default spawn via the 1s tick; on the very first map entry regenerate it
    // around the actual entry coordinate when no army is using it yet.
    if ((validX || validY) && !slg.mapEnteredBefore && !(slg.armies || []).length &&
        (Number(slg.nodesCenterX) !== Number(slg.x) || Number(slg.nodesCenterY) !== Number(slg.y))) {
      slg.nodes = [];
      slg.nodesCenterX = Number(slg.x) || 15;
      slg.nodesCenterY = Number(slg.y) || 15;
      ensureSlg(s);
    }
    slg.mapEnteredBefore = true;
    slg.inMap = true;
    slg.nodePushLeft = 3;
    slg.nodePushAt = now + 4000;
    store.save();
    const nowSec = Math.floor(s.createdAt / 1000);
    // Re-entering the map must restore the live node set *and* every army that
    // is still travelling/gathering, otherwise reloading the page loses them.
    const sceneMessages = slg.nodes
      .filter(function (n) { return !(n.deadUntil && n.deadUntil > now); })
      .map(function (n) { return { SCMapNodeUpdate: slgNodeObj(n) }; });
    slg.armies.forEach(function (a) {
      armySceneMessages(s, a, now).forEach(function (m) { sceneMessages.push(m); });
    });
    out.push(worldInfoNtf(s));
    out.push({
      name: "SCEnterMapResp",
      obj: {
        X: slg.x,
        Y: slg.y,
        WorldInfo: {
          VirtualWorldId: slg.worldId,
          WorldType: 1,
          CreateTime: nowSec,
          ServerId: p.serverId,
          SeasonId: slg.seasonId,
          SeasonStartSec: nowSec,
          SeasonCreateTimeSec: nowSec
        },
        ThroneBossKilled: false,
        SeasonDefaultAreaId: 1,
        SeasonServerBornMap: {}
      }
    });
    out.push({
      name: "SCNotifySceneMessages",
      obj: { Vwid: slg.worldId, Finish: true, messages: sceneMessages },
      // The client switches into the map scene asynchronously; node pushes
      // that arrive before isInSlgMap is true are dropped by the client.
      delayMs: 2500
    });
    return out;
  },

  CSEnterMapReqNew: function (ctx, body) {
    return explicit.CSEnterMapReq(ctx, body);
  },

  CSExitMapReq: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const now = Date.now();
    const out = advanceArmies(s, now);
    slg.inMap = false;
    store.save();
    out.push({ name: "SCExitMapResp", obj: { Vwid: slg.worldId } });
    return out;
  },

  CSQueryArmyProgressInfoReq: function (ctx, body) {
    const s = store.get();
    // The client polls this when it believes a march progress entry is missing
    // (observed 4-5Hz bursts). With no active army there is nothing to advance
    // or persist, so answer immediately without initialising the world map.
    const rawSlg = s && s.slg;
    if (!rawSlg || !Array.isArray(rawSlg.armies) || rawSlg.armies.length === 0) {
      return [{ name: "SCNoticeArmyProgressInfoNtf", obj: { ProgressUpdates: [], ProgressDeletes: [] } }];
    }
    const slg = ensureSlg(s);
    const now = Date.now();
    const out = advanceArmies(s, now);
    const updates = slg.armies.map(function (a) { return armyProgressObj(s, a, now); });
    out.push({ name: "SCNoticeArmyProgressInfoNtf", obj: { ProgressUpdates: updates, ProgressDeletes: [] } });
    return out;
  },

  CSMapPlayerMove: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const size = config.slgMapSize(2);
    if (body) {
      const bx = Number(body.X);
      const by = Number(body.Y);
      // Out-of-bounds coordinates are rejected (position unchanged).
      if (Number.isFinite(bx) && bx >= 1 && bx <= size.width - 1) slg.x = bx;
      if (Number.isFinite(by) && by >= 1 && by <= size.height - 1) slg.y = by;
      store.save();
    }
    return [{ name: "SCMapPlayerMove", obj: { X: slg.x, Y: slg.y, Vwid: slg.worldId } }];
  },

  // ---- world-map march / fight ----
  CSArmyGoToBattleReq: function (ctx, body) {
    return worldMarch(ctx, body, 1);
  },

  CSArmySetout: function (ctx, body) {
    return worldMarch(ctx, body, 2);
  },

  // Travel-time preview used by the march dialog before confirming.
  CSSlgGetArmyTimeCostReq: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const b = body || {};
    let node = null;
    if (Number(b.TargetNodeId) > 0) node = findSlgNodeById(s, b.TargetNodeId);
    if (!node) node = findSlgNode(s, Number(b.TargetX), Number(b.TargetY));
    const origin = { x: Number(slg.x) || slg.homeX, y: Number(slg.y) || slg.homeY };
    const target = node ? { x: node.x, y: node.y } : { x: Number(b.TargetX), y: Number(b.TargetY) };
    const total = Number.isFinite(target.x) && Number.isFinite(target.y)
      ? marchTravelMs(origin.x, origin.y, target.x, target.y)
      : SLG_TUNING.minTravelMs;
    return [{
      name: "SCSlgGetArmyTimeCostResp",
      obj: {
        TotalTime: total,
        DuplicateTotalTime: [total],
        CostEnergy: SLG_TUNING.energyCost,
        BattleFieldType: Number(b.BattleFieldType) || 0
      }
    }];
  },

  // Army preview: real move speed, combat score and gather rate so the march
  // dialog can show a truthful arrival time and resource estimate.
  CSArmyGoToBattlePreviewReq: function (ctx, body) {
    const s = store.get();
    const b = body || {};
    return [{
      name: "SCArmyGoToBattlePreviewResp",
      obj: {
        FormationType: Number(b.FormationType) || 0,
        CombatScore: playerCombatScore(s),
        Soldiers: {},
        GatherSpeed: SLG_TUNING.gatherSpeed,
        GatherSpeedNew: SLG_TUNING.gatherSpeed,
        BattleFieldType: Number(b.BattleFieldType) || 0,
        RoleId: s.player.roleId,
        FairyCanLeadSoldiers: {},
        FinalMoveSpeed: SLG_TUNING.moveSpeed,
        ExtraMoveCostSec: 0
      }
    }];
  },

  CSClaimSlgFreeEnergyReq: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const now = Date.now();
    const out = advanceArmies(s, now);
    const date = new Date(now);
    // slg_free_energy 配置为 [[hour, amount], ...]（默认 [12,120] / [18,120]）。
    // 最近一个已过去的时段可领一次，响应始终返回下一个时段。
    const sched = (Array.isArray(SLG_TUNING.freeEnergySchedule) && SLG_TUNING.freeEnergySchedule.length)
      ? SLG_TUNING.freeEnergySchedule
      : [{ hour: 12, amount: 120 }, { hour: 18, amount: 120 }];
    let lastSlot = null;
    let lastAmount = 0;
    let nextSlot = null;
    sched.forEach(function (slot) {
      const hour = Math.max(0, Math.min(23, Math.round(combatFiniteNum(slot && slot.hour, 0))));
      const amount = Math.max(1, Math.round(combatFiniteNum(slot && slot.amount, SLG_TUNING.freeEnergy)));
      const t = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, 0, 0, 0).getTime();
      if (t <= now) {
        lastSlot = t;
        lastAmount = amount;
      } else if (nextSlot === null) {
        nextSlot = t;
      }
    });
    if (lastSlot === null) {
      const last = sched[sched.length - 1] || { hour: 18, amount: 120 };
      const hour = Math.max(0, Math.min(23, Math.round(combatFiniteNum(last.hour, 18))));
      lastSlot = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1, hour, 0, 0, 0).getTime();
      lastAmount = Math.max(1, Math.round(combatFiniteNum(last.amount, SLG_TUNING.freeEnergy)));
    }
    if (nextSlot === null) {
      const first = sched[0] || { hour: 12, amount: 120 };
      const hour = Math.max(0, Math.min(23, Math.round(combatFiniteNum(first.hour, 12))));
      nextSlot = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, hour, 0, 0, 0).getTime();
    }
    const slotKey = String(lastSlot);
    if (!slg.freeEnergyClaimed[slotKey] && energyCount(s) < SLG_TUNING.energyMax) {
      const add = Math.min(lastAmount, SLG_TUNING.energyMax - energyCount(s));
      if (add > 0) {
        addItem(s, SLG_TUNING.energyItemId, add);
        slg.freeEnergyClaimed[slotKey] = true;
        out.push(itemListPush(s));
      }
    }
    store.save();
    out.push({ name: "SCClaimSlgFreeEnergyResp", obj: { NextFreeEnergyClaimTime: nextSlot } });
    return out;
  },

  CSArmyInfoListReq: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const now = Date.now();
    const out = advanceArmies(s, now);
    const active = slg.armies.map(function (a) { return armyObj(s, a); });
    const busy = {};
    slg.armies.forEach(function (a) { busy[Number(a.formationType) || DEFAULT_FORMATION] = true; });
    const requested = (body && Array.isArray(body.BuildIds) && body.BuildIds.length)
      ? body.BuildIds
      : [DEFAULT_FORMATION, 40002, 40003];
    const idle = requested
      .map(function (id) { return Number(id) || DEFAULT_FORMATION; })
      .filter(function (id) { return !busy[id]; })
      .map(function (id) { return idleArmyObj(s, id); });
    out.push({
      name: "SCArmyInfoListResp",
      obj: {
        RoleId: s.player.roleId,
        ArmyInfoList: active.concat(idle),
        SpyOnArmyList: [],
        BattleFieldType: 0
      }
    });
    return out;
  },

  CSArmyReturn: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const now = Date.now();
    const id = Number(body && body.ArmyId) || 0;
    const out = advanceArmies(s, now);
    const target = slg.armies.find(function (a) { return Number(a.id) === id; });
    if (target) recallArmy(s, target, now, out);
    store.save();
    out.push({
      name: "SCArmyReturnCityResp",
      obj: {
        RoleId: s.player.roleId,
        ArmyInfoList: slg.armies.map(function (a) { return armyObj(s, a); }),
        SpyOnArmyList: [],
        BattleFieldType: 0
      }
    });
    return out;
  },

  CSArmyRecallReq: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const now = Date.now();
    const formation = Number(body && body.FormationType) || 0;
    const out = advanceArmies(s, now);
    slg.armies.forEach(function (a) {
      if (!formation || Number(a.formationType) === formation) recallArmy(s, a, now, out);
    });
    store.save();
    out.push({
      name: "SCArmyRecallResp",
      obj: {
        RoleId: s.player.roleId,
        ArmyInfoList: slg.armies.map(function (a) { return armyObj(s, a); }),
        BattleFieldType: 0
      }
    });
    return out;
  },

  CSArmyRecall: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const now = Date.now();
    const armyId = Number(body && body.ArmyId) || 0;
    const metaId = Number(body && body.MetaId) || 0;
    const out = advanceArmies(s, now);
    const matchArmy = function (a) {
      const id = Number(a.id) || 0;
      const formation = Number(a.formationType) || 0;
      if (armyId > 0 && (id === armyId || formation === armyId || Number(a.slgArmyId) === armyId)) return true;
      if (metaId > 0 && (id === metaId || formation === metaId || Number(a.slgArmyId) === metaId)) return true;
      return false;
    };
    let targets = slg.armies.filter(matchArmy);
    if (!targets.length && armyId <= 0 && metaId <= 0 && slg.armies.length) targets = [slg.armies[0]];
    targets.forEach(function (a) {
      recallArmy(s, a, now, out);
    });
    store.save();
    out.push({
      name: "SCArmyRecallResp",
      obj: {
        RoleId: s.player.roleId,
        ArmyInfoList: slg.armies.map(function (a) { return armyObj(s, a); }),
        BattleFieldType: 0
      }
    });
    return out;
  },

  CSArmyFormInfo: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    if (!slg.armyForms || typeof slg.armyForms !== "object") slg.armyForms = {};
    const list = Object.keys(slg.armyForms).map(function (k) {
      const f = slg.armyForms[k] || {};
      const soldiers = {};
      const rawSoldiers = f.Soldiers && typeof f.Soldiers === "object" ? f.Soldiers : (f.soldiers && typeof f.soldiers === "object" ? f.soldiers : {});
      Object.keys(rawSoldiers).forEach(function (sk) {
        const id = Number(sk) || 0;
        const n = Number(rawSoldiers[sk]) || 0;
        if (id > 0 && n > 0) soldiers[String(id)] = n;
      });
      return {
        Id: Number(f.Id != null ? f.Id : k) || 0,
        HeroIds: (Array.isArray(f.HeroIds) ? f.HeroIds : (Array.isArray(f.heroIds) ? f.heroIds : [])).map(Number),
        Soldiers: soldiers
      };
    }).filter(function (f) { return f.Id > 0; }).sort(function (a, b) { return a.Id - b.Id; });
    return [{ name: "SCArmyFormInfo", obj: { MapArmyFormInfo: list } }];
  },

  // Speed up the current leg. ItemId is consumed when the player owns it,
  // otherwise the speed-up is paid with 20 灵玉 (item 2).
  CSArmySpeedUpReq: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const now = Date.now();
    const out = advanceArmies(s, now);
    const buildId = Number(body && body.BuildId) || 0;
    const itemId = Number(body && body.ItemId) || 0;
    const armyId = Number(body && body.ArmyId) || 0;
    const target = slg.armies.find(function (a) {
      if (armyId > 0) return Number(a.id) === armyId;
      return !buildId || Number(a.formationType) === buildId;
    });
    if (target) {
      const hasItem = itemId > 0 && (Number(s.items[String(itemId)]) || 0) > 0;
      const canPay = hasItem || (Number(s.items["2"]) || 0) >= 20;
      if (canPay) {
        if (hasItem) {
          s.items[String(itemId)] = Number(s.items[String(itemId)]) - 1;
          if (!s.items[String(itemId)]) delete s.items[String(itemId)];
          progressTrack.trackItemSpent(s, itemId, 1);
        } else {
          s.items["2"] = Number(s.items["2"]) - 20;
          progressTrack.trackItemSpent(s, 2, 20);
        }
        speedUpArmy(target, now);
        out.push(progressPush(s, target, now));
        out.push(itemListPush(s));
      }
    }
    store.save();
    out.push({
      name: "SCArmySpeedUpResp",
      obj: {
        RoleId: s.player.roleId,
        ArmyInfoList: slg.armies.map(function (a) { return armyObj(s, a); }),
        BattleFieldType: 0
      }
    });
    return out;
  },

  CSArmySpeedup: function (ctx, body) {
    // Proto fields are {Id, ShopMetaId, UseDiamond}; target the exact army.
    return explicit.CSArmySpeedUpReq(ctx, {
      ArmyId: Number(body && body.Id) || 0,
      BuildId: 0,
      ItemId: 0,
      UseDiamond: !!(body && body.UseDiamond),
      RoleId: 0
    });
  },

  CSMapSearch: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const now = Date.now();
    advanceArmies(s, now);
    const wantType = Number(body && body.Type);
    const wantId = body && body.Id ? String(body.Id) : "";
    let pool = slg.nodes.filter(function (n) {
      if (n.ownerId) return false;
      if (n.deadUntil && n.deadUntil > now) return false;
      // Type 0 = monster, 1 = resource (client WorldMapMainShowType).
      if (wantType === 0) return n.type === 2;
      return n.type === 3 && Number(n.remain) > 0;
    });
    if (wantId) {
      const byId = pool.filter(function (n) { return String(n.id) === wantId; });
      if (!byId.length) {
        // Unknown node id: return an empty result instead of the nearest node.
        return [{ name: "SCMapSearch", obj: { X: slg.x, Y: slg.y, NodeId: 0, ServerPos: 0, Points: [] } }];
      }
      pool = byId;
    }
    if (!pool.length) return [{ name: "SCMapSearch", obj: { X: slg.x, Y: slg.y, NodeId: 0, ServerPos: 0, Points: [] } }];
    let best = pool[0];
    let bestD = Infinity;
    pool.forEach(function (n) {
      const d = (n.x - slg.x) * (n.x - slg.x) + (n.y - slg.y) * (n.y - slg.y);
      if (d < bestD) { bestD = d; best = n; }
    });
    return [{
      name: "SCMapSearch",
      obj: {
        X: best.x,
        Y: best.y,
        NodeId: best.id,
        ServerPos: 0,
        Points: [{ X: slg.x, Y: slg.y, Vwid: 0 }, { X: best.x, Y: best.y, Vwid: 0 }]
      }
    }];
  },

  CSMapSearchInfo: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const monRows = config.slgMonsters();
    const maxCfgLv = monRows.reduce(function (m, r) { return Math.max(m, Number(r.level) || 0); }, 1);
    const nodeLv = (slg.nodes || []).filter(function (n) { return Number(n.type) === 2; }).reduce(function (m, n) { return Math.max(m, Number(n.level) || 0); }, 0);
    const npcLevelLimit = Math.max(1, Number(slg.npcLevelLimit) || nodeLv || maxCfgLv || 1);
    const beatable = Math.max(1, Math.floor(playerCombatScore(s) / 700));
    const npcCanAttackLevel = Math.max(1, Math.min(npcLevelLimit, beatable));
    slg.npcLevelLimit = npcLevelLimit;
    slg.npcCanAttackLevel = npcCanAttackLevel;
    slg.mapSearchInfoAt = Date.now();
    store.save();
    return [{ name: "SCMapSearchInfo", obj: { npcLevelLimit: npcLevelLimit, npcCanAttackLevel: npcCanAttackLevel } }];
  },

  CSQueryMapBookMarkReq: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCQueryMapBookMarkResp", obj: { BookMarks: bookMarkState(s).map(bookMarkObj) } }];
  },

  CSDoMapBookMarkReq: function (ctx, body) {
    const s = store.get();
    const list = bookMarkState(s);
    const b = body || {};
    const replaced = [];
    const replaceId = Number(b.NeedToReplaceId) || 0;
    if (b.IsReplace && replaceId > 0) {
      const idx = list.findIndex(function (m) { return Number(m.Id) === replaceId; });
      if (idx >= 0) {
        const old = list[idx];
        old.IsRead = true;
        old.NeedNotify = false;
        replaced.push(bookMarkObj(old));
        list.splice(idx, 1);
      }
    }
    const nextId = list.reduce(function (a, m) { return Math.max(a, Number(m.Id) || 0); }, 1000) + 1;
    const mark = {
      Id: nextId,
      Type: Number(b.Type) || 0,
      TypeApp: Number(b.TypeApp) || 0,
      Name: String(b.Name || "书签").slice(0, 12),
      Position: b.Position || { X: (s.slg && s.slg.x) || 0, Y: (s.slg && s.slg.y) || 0, Vwid: (s.slg && s.slg.worldId) || 1 },
      ExpireTimeMs: Number(b.ExpireTimsMs) || 0,
      CreateTimeMs: Date.now(),
      NeedNotify: !!b.NeedNotify,
      Level: Number(b.Level) || 0,
      IsRead: false,
      NotifyTimeMs: 0,
      NodeType: Number(b.SceneNodeType) || 0,
      Vwid: Number(b.Vwid) || (s.slg && s.slg.worldId) || 1,
      ServerId: Number(b.ServerId) || s.player.serverId
    };
    list.push(mark);
    store.save();
    return [{ name: "SCDoMapBookMarkResp", obj: { BookMark: bookMarkObj(mark), ReplaceMark: replaced } }];
  },

  CSDeleteMapBookMarkReq: function (ctx, body) {
    const s = store.get();
    const list = bookMarkState(s);
    const id = Number(body && body.Id) || 0;
    const idx = list.findIndex(function (m) { return Number(m.Id) === id; });
    let removed = null;
    if (idx >= 0) {
      removed = list[idx];
      list.splice(idx, 1);
      store.save();
    }
    return [{ name: "SCDeleteMapBookMarkResp", obj: { BookMark: removed ? bookMarkObj(removed) : {} } }];
  },

  CSReadedMapBookMarkReq: function (ctx, body) {
    const s = store.get();
    const list = bookMarkState(s);
    const id = Number(body && body.Id) || 0;
    const m = list.find(function (x) { return Number(x.Id) === id; });
    if (m) {
      m.IsRead = true;
      store.save();
    }
    return [{ name: "SCReadedMapBookMarkResp", obj: { BookMark: m ? bookMarkObj(m) : {} } }];
  },

  CSRenameMapBookMarkReq: function (ctx, body) {
    const s = store.get();
    const list = bookMarkState(s);
    const id = Number(body && body.Id) || 0;
    const m = list.find(function (x) { return Number(x.Id) === id; });
    if (m && body && body.Name) {
      m.Name = String(body.Name).slice(0, 12);
      store.save();
    }
    return [{ name: "SCRenameMapBookMarkReq", obj: { BookMark: m ? bookMarkObj(m) : {} } }];
  },

  CSBattleStageStartReq: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    const stageId = Number(body && body.BattleStageId) || (s.battle && s.battle.stage) || 1001;
    const battleType = Number(body && body.BattleTypeId) || 1;
    const reqIndex = Number(body && body.ReqIndex) || 0;
    const row = config.barrierRow(stageId);
    s.battle = s.battle || { open: true, stage: 1001, pass: 0 };
    if (battleType === 6) {
      const ports = config.rawTable("climbing_tbclimbingport");
      const portRow = Array.isArray(ports) ? ports.find(function (r) { return Number(r.id) === stageId; }) : null;
      if (!portRow) {
        return [{
          name: "SCBattleStartResp",
          obj: {
            RoleId: p.roleId,
            BattleType: battleType,
            BattleId: stageId,
            ReqIndex: reqIndex,
            Query: !!(body && body.Query),
            BattleV2: { MonsterGroupId: 0, SceneId: 0, ReportUniqueId: "", RandomSeed: 0, BattleRound: 0, SkillPause: false, SceneBuffers: [] }
          }
        }];
      }
      const mons = Array.isArray(portRow.monstersId) ? portRow.monstersId[0] : portRow.monstersId;
      const b = pveStageBattleBundle(s, stageId, {
        showCombat: Number(portRow.suggest_power) || 0,
        monstersId: Number(mons) || 0,
        sceneId: Number(portRow.scene_id) || 100
      });
      const reportId = "climb-" + stageId + "-" + p.roleId + "-" + Date.now();
      const seed = Math.floor(Math.random() * 0x7fffffff) + 1;
      s.battle.open = true;
      s.battle.pending = { stageId: stageId, battleType: battleType, reqIndex: reqIndex, reportId: reportId, seed: seed, createdAt: Date.now() };
      store.save();
      return [{
        name: "SCBattleStartResp",
        obj: {
          RoleId: p.roleId,
          BattleType: battleType,
          BattleId: stageId,
          ReqIndex: reqIndex,
          Query: !!(body && body.Query),
          BattleV2: {
            Attacker: b.attacker,
            Defender: b.defender,
            RandomSeed: seed,
            ReportUniqueId: reportId,
            MonsterGroupId: b.monsterGroupId,
            SceneId: b.sceneId,
            BattleRound: 0,
            SkillPause: !!(body && body.SkillPause),
            SceneBuffers: []
          }
        }
      }];
    }
    const pass = Number(s.battle.pass) || 0;
    // The next playable stage is the first barrier, or the successor of the
    // last passed stage. Replaying already-cleared stages stays allowed, but
    // skipping ahead or starting a non-existent stage is rejected.
    let nextStage = 1001;
    if (pass > 0) {
      const passRow = config.barrierRow(pass);
      nextStage = Number(passRow && passRow.nextId) || (pass + 1);
    }
    const unlocked = !!row && stageId >= 1001 && stageId <= nextStage;
    if (!unlocked) {
      return [{
        name: "SCBattleStartResp",
        obj: {
          RoleId: p.roleId,
          BattleType: battleType,
          BattleId: stageId,
          ReqIndex: reqIndex,
          Query: !!(body && body.Query),
          BattleV2: { MonsterGroupId: 0, SceneId: 0, ReportUniqueId: "", RandomSeed: 0, BattleRound: 0, SkillPause: false, SceneBuffers: [] }
        }
      }];
    }
    const b = pveStageBattleBundle(s, stageId);
    const reportId = "pve-" + battleType + "-" + stageId + "-" + p.roleId + "-" + Date.now();
    const seed = Math.floor(Math.random() * 0x7fffffff) + 1;
    s.battle.open = true;
    s.battle.pending = { stageId: stageId, battleType: battleType, reqIndex: reqIndex, reportId: reportId, seed: seed, createdAt: Date.now() };
    store.save();
    return [{
      name: "SCBattleStartResp",
      obj: {
        RoleId: p.roleId,
        BattleType: battleType,
        BattleId: stageId,
        ReqIndex: reqIndex,
        Query: !!(body && body.Query),
        BattleV2: {
          Attacker: b.attacker,
          Defender: b.defender,
          RandomSeed: seed,
          ReportUniqueId: reportId,
          MonsterGroupId: b.monsterGroupId,
          SceneId: b.sceneId,
          BattleRound: 0,
          SkillPause: !!(body && body.SkillPause),
          SceneBuffers: []
        }
      }
    }];
  },

  CSFightCheckReq: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    const pending = (s.battle && s.battle.pending) || null;
    const stageId = Number(body && body.BattleId) || Number(pending && pending.stageId) || (s.battle && s.battle.stage) || 1001;
    const battleType = Number(body && body.BattleType) || Number(pending && pending.battleType) || 1;
    const reportId = String((body && body.ReportUniqueId) || "");
    const claimedWin = !!(body && (body.IsPass || Number(body.Result) === 1));
    // A settlement is only accepted for a battle this session actually started
    // and with the matching ReportUniqueId; forged results are rejected.
    const validPending = !!(pending && Number(pending.stageId) === stageId &&
      pending.reportId && reportId && reportId === pending.reportId &&
      Date.now() - Number(pending.createdAt || Date.now()) < 30 * 60 * 1000);
    const win = claimedWin && validPending;
    let climbRow = null;
    if (battleType === 6) {
      const ports = config.rawTable("climbing_tbclimbingport");
      const pr = Array.isArray(ports) ? ports.find(function (r) { return Number(r.id) === stageId; }) : null;
      if (pr) {
        const mons = Array.isArray(pr.monstersId) ? pr.monstersId[0] : pr.monstersId;
        climbRow = pr;
        var _climbBundleRow = { showCombat: Number(pr.suggest_power) || 0, monstersId: Number(mons) || 0, sceneId: Number(pr.scene_id) || 100 };
      }
    }
    const b = pveStageBattleBundle(s, stageId, _climbBundleRow);
    const rewards = [];
    if (battleType === 1 && win) {
      s.battle = s.battle || { open: true, stage: 1001, pass: 0 };
      if (stageId > (Number(s.battle.pass) || 0)) {
        const passNow = Date.now();
        const wasStarted = battleStage.isHookStarted(s);
        const prevStageId = Number(s.battle.stage) || 1001;
        battleStage.advanceOnPass(s, {
          wasStarted: wasStarted,
          prevStageId: prevStageId,
          passedStageId: stageId,
          nextStageId: Number(b.row.nextId) || (stageId + 1),
          now: passNow
        });
        if (!s.battle.passedRewarded || typeof s.battle.passedRewarded !== "object") s.battle.passedRewarded = {};
        s.battle.passedRewarded["1:" + stageId] = true;
        config.pairsToItems(b.row.rewards).forEach(function (it) {
          addItem(s, it.ItemId, it.ItemNum);
          rewards.push(it);
        });
      }
    }
    if (battleType === 6 && win && climbRow) {
      if (!s.pve || typeof s.pve !== "object") s.pve = {};
      if (!s.pve.climbing || typeof s.pve.climbing !== "object") {
        s.pve.climbing = { level: Number(climbRow.id) || 10001, rewardedChapter: [], rewardedMilestone: [], rewardedPersonalMilestone: [], rewardedLevels: [], passedLevels: [], reports: [], winCount: 0, loseCount: 0 };
      }
      const cst = s.pve.climbing;
      if (!Array.isArray(cst.passedLevels)) cst.passedLevels = [];
      if (cst.passedLevels.indexOf(stageId) < 0) cst.passedLevels.push(stageId);
      const nextLevel = Number(climbRow.next_id) || (stageId + 1);
      if (nextLevel > Number(cst.level || 0)) cst.level = nextLevel;
      config.pairsToItems(climbRow.reward || []).forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        rewards.push(it);
      });
      cst.winCount = (Number(cst.winCount) || 0) + 1;
      if (!Array.isArray(cst.reports)) cst.reports = [];
      cst.reports.unshift({
        Combat: playerCombatScore(s),
        Level: stageId,
        SoliderLevel: 1,
        WinLose: 1,
        ReportUrl: reportId || (pending && pending.reportId) || "",
        Battles: []
      });
      if (cst.reports.length > 50) cst.reports.length = 50;
    } else if (battleType === 6 && validPending && !win) {
      if (s.pve && s.pve.climbing && typeof s.pve.climbing === "object") {
        s.pve.climbing.loseCount = (Number(s.pve.climbing.loseCount) || 0) + 1;
      }
    }
    if (s.battle && pending && validPending) s.battle.pending = null;
    const reportUniqueId = reportId || (pending && pending.reportId) || "";
    const details = buildFightDetailsV2(s, b, {
      win: win,
      seed: Number(pending && pending.seed) || 0,
      reportId: reportUniqueId,
      battleType: battleType,
      stageId: stageId,
      monsterGroupId: b.monsterGroupId
    });
    const fightResp = {
      Battle: {
        Attacker: b.attacker,
        Defender: b.defender,
        RandomSeed: Number(pending && pending.seed) || 0,
        ReportUniqueId: reportUniqueId,
        MonsterGroupId: b.monsterGroupId,
        SceneId: b.sceneId
      },
      WinTeamId: win ? 1 : 2,
      Details: details,
      Params: [],
      Version: "4.6.3.0",
      ErrorCode: validPending ? 0 : 1,
      BattleType: battleType,
      BattleId: stageId
    };
    storeProtoBattleRecord(s, reportUniqueId, fightResp);
    const changed = evaluateTasks(s);
    store.save();
    const out = [
      { name: "SCFightResultRespV2", obj: fightResp },
      {
        name: "SCBattleStagePassResp",
        obj: {
          RoleId: p.roleId,
          OfflineLimit: OFFLINE_LIMIT_MS,
          PassBattleStageId: stageId,
          BattleStageInfo: battleStageObj(s),
          RewardItems: rewards,
          BattleTypeId: battleType,
          BattleResult: win ? 1 : 2,
          BattleDetailsV2: details,
          BattleReportUrl: reportUniqueId
        }
      }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    if (rewards.length) out.push(itemListPush(s));
    return out;
  },

  CSBattleStageInfoReq: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    const info = battleStageObj(s);
    return [{
      name: "SCBattleStageInfoResp",
      obj: {
        RoleId: p.roleId,
        IsOpen: !!(s.battle && s.battle.open),
        OfflineLimit: OFFLINE_LIMIT_MS,
        BattleStageInfo: info
      }
    }];
  },

  CSOpenBattleStageReq: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    battleStage.ensureBattle(s);
    s.battle.open = true;
    const changed = evaluateTasks(s);
    store.save();
    const out = [{
      name: "SCOpenBattleStageResp",
      obj: {
        RoleId: p.roleId,
        OfflineLimit: OFFLINE_LIMIT_MS,
        BattleStageInfo: battleStageObj(s)
      }
    }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSGetBattleStageOfflineRewardsReq: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    const now = Date.now();
    const preview = battleStage.previewOfflineRewards(s, now);
    const rewards = preview.rewards;
    const totalMs = preview.totalMs;
    const out = [];
    if (rewards.length) {
      rewards.forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
      });
      battleStage.resetOfflineAfterClaim(s, now);
      store.save();
      out.push({
        name: "SCGetBattleStageOfflineRewardsResp",
        obj: {
          RoleId: p.roleId,
          OfflineLimit: OFFLINE_LIMIT_MS,
          OfflineDuration: totalMs,
          BattleStageInfo: battleStageObj(s),
          OfflineRewards: rewards
        }
      });
      out.push(itemListPush(s));
    } else {
      // Nothing due yet (< one offline_rate cycle or 1-1 not cleared): never
      // reset timers/history or player.lastOffline so progress keeps accruing.
      out.push({
        name: "SCGetBattleStageOfflineRewardsResp",
        obj: {
          RoleId: p.roleId,
          OfflineLimit: OFFLINE_LIMIT_MS,
          OfflineDuration: totalMs,
          BattleStageInfo: battleStageObj(s),
          OfflineRewards: []
        }
      });
    }
    return out;
  },

  CSBattleStagePassReq: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    const passed = Number(body && body.PassBattleStageId) || 0;
    s.battle = s.battle || { open: true, stage: 1001, pass: 0 };
    const prevPass = Number(s.battle.pass) || 0;
    const prevStageId = Number(s.battle.stage) || 1001;
    const wasStarted = battleStage.isHookStarted(s);
    const row = config.barrierRow(passed);
    const pending = s.battle.pending || null;
    let rewards = [];
    let settled = false;
    // Only settle a real, just-finished battle for this exact stage; never let
    // the client self-report an arbitrary/unlocked stage id for rewards.
    const nextStageRowOk = !!(row && pending && Number(pending.stageId) === passed &&
      passed === (Number(s.battle.stage) || 1001));
    if (row && passed > 0 && passed > prevPass && nextStageRowOk) {
      battleStage.advanceOnPass(s, {
        wasStarted: wasStarted,
        prevStageId: prevStageId,
        passedStageId: passed,
        nextStageId: row && Number(row.nextId) ? Number(row.nextId) : passed + 1,
        now: Date.now()
      });
      if (!s.battle.passedRewarded || typeof s.battle.passedRewarded !== "object") s.battle.passedRewarded = {};
      s.battle.passedRewarded["1:" + passed] = true;
      rewards = config.pairsToItems(row && row.rewards);
      rewards.forEach(function (it) { addItem(s, it.ItemId, it.ItemNum); });
      s.battle.pending = null;
      settled = true;
    }
    const alreadyPassed = passed > 0 && passed <= prevPass;
    const win = !!row && (settled || alreadyPassed);
    const battleType = Number(pending && Number(pending.stageId) === passed && pending.battleType) || 1;
    let rowOverride = null;
    if (battleType === 6) {
      const ports = config.rawTable("climbing_tbclimbingport");
      const pr = Array.isArray(ports) ? ports.find(function (r) { return Number(r.id) === passed; }) : null;
      if (pr) {
        const mons = Array.isArray(pr.monstersId) ? pr.monstersId[0] : pr.monstersId;
        rowOverride = { showCombat: Number(pr.suggest_power) || 0, monstersId: Number(mons) || 0, sceneId: Number(pr.scene_id) || 100 };
      }
    }
    const battleBundle = pveStageBattleBundle(s, passed, rowOverride);
    const reportUniqueId = (pending && Number(pending.stageId) === passed && pending.reportId) || "";
    const details = buildFightDetailsV2(s, battleBundle, {
      win: win,
      seed: Number(pending && pending.seed) || 0,
      reportId: reportUniqueId,
      battleType: battleType,
      stageId: passed,
      monsterGroupId: battleBundle.monsterGroupId
    });
    const changed = evaluateTasks(s);
    store.save();
    const out = [
      {
        name: "SCBattleStagePassResp",
        obj: {
          RoleId: p.roleId,
          OfflineLimit: OFFLINE_LIMIT_MS,
          PassBattleStageId: passed,
          BattleStageInfo: battleStageObj(s),
          RewardItems: rewards,
          BattleTypeId: battleType,
          BattleResult: win ? 1 : 2,
          BattleDetailsV2: details,
          BattleReportUrl: reportUniqueId
        }
      }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    out.push({ name: "SCItemListResp", obj: { RoleId: p.roleId, ItemList: itemListObj(s) } });
    return out;
  },

  // ---- arena (single-player ladder vs. local bots) ----
  CSArenaOpponents: function (ctx, body) {
    const s = store.get();
    return [{
      name: "SCArenaOpponentsResp",
      obj: { Members: ARENA_BOTS.map(function (b, i) { return arenaBotObj(s, b, i); }) }
    }];
  },

  CSArenaRankInfo: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    return [{
      name: "SCArenaRankInfoResp",
      obj: {
        Season: 1,
        Episode: 1,
        NextEpisodeTime: now + 7 * 86400 * 1000,
        NextSeasonTime: now + 30 * 86400 * 1000,
        Stage: 1,
        Members: arenaMembersObj(s),
        Self: arenaSelfObj(s),
        AttackCounts: (s.arena && s.arena.attacks) || 5
      }
    }];
  },

  CSArenaAttack: function (ctx, body) {
    const s = store.get();
    const targetId = Number(body && body.RoleId) || 0;
    const sArena = s.arena || (s.arena = { score: 1000, rank: 1, attacks: 5, wins: 0 });
    const now = Date.now();
    const today = todayKey(now);
    if (sArena.attacksDay !== today) {
      sArena.attacksDay = today;
      sArena.attacks = 5;
    }
    if (!Number.isFinite(Number(sArena.attacks))) sArena.attacks = 5;
    if (!Number.isFinite(Number(sArena.score))) sArena.score = 1000;
    const index = ARENA_BOTS.findIndex(function (b) { return b.roleId === targetId; });
    const attackerBefore = arenaSelfObj(s);
    if (index < 0) {
      return [{
        name: "SCArenaAttackResp",
        obj: {
          Attacker: attackerBefore,
          Defender: arenaBotObj(s, { roleId: targetId, name: "" }, 0),
          AttackerScoreChange: 0,
          DefenderScoreChange: 0,
          BattleReport: ""
        }
      }];
    }
    const bot = ARENA_BOTS[index];
    const defenderBefore = arenaBotObj(s, bot, index);
    if ((Number(sArena.attacks) || 0) <= 0) {
      return [{
        name: "SCArenaAttackResp",
        obj: {
          Attacker: attackerBefore,
          Defender: defenderBefore,
          AttackerScoreChange: 0,
          DefenderScoreChange: 0,
          BattleReport: ""
        }
      }];
    }
    // 真实战力对比：默认初始玩家（约 2230）可战胜低战力首名对手，
    // 高战力对手（5200/12800）进入败局扣分分支。
    const attackerPower = Math.max(1, Math.round(playerCombatScore(s)));
    const defenderPower = Math.max(1, Math.round(combatFiniteNum(bot.power, 1000)));
    const win = attackerPower >= defenderPower;
    const attackerScoreBefore = Math.max(0, Math.round(combatFiniteNum(sArena.score, 1000)));
    const defenderScoreBefore = Math.max(0, Math.round(combatFiniteNum(defenderBefore.Score, 0)));
    let attackerDelta = win ? 10 : -5;
    if (attackerScoreBefore + attackerDelta < 0) attackerDelta = -attackerScoreBefore;
    const defenderDelta = win ? -Math.min(10, defenderScoreBefore) : 5;
    sArena.attacks = Math.max(0, (Number(sArena.attacks) || 0) - 1);
    sArena.score = Math.max(0, attackerScoreBefore + attackerDelta);
    if (win) sArena.wins = Math.max(0, Math.round(combatFiniteNum(sArena.wins, 0))) + 1;
    else sArena.losses = Math.max(0, Math.round(combatFiniteNum(sArena.losses, 0))) + 1;
    bumpCounter(s, "arenaBattles", 1);
    const changed = evaluateTasks(s);
    const attackerAfter = arenaSelfObj(s);
    const defenderAfter = Object.assign({}, defenderBefore, {
      Score: Math.max(0, defenderScoreBefore + defenderDelta)
    });
    const report = {
      Version: 1,
      Mode: "ClassicArena",
      TimestampMs: now,
      Result: win ? "Win" : "Lose",
      Winner: win ? "Attacker" : "Defender",
      Attacker: {
        RoleId: Number(s.player.roleId) || 0,
        Name: s.player.name || "",
        Power: attackerPower,
        ScoreBefore: attackerScoreBefore,
        ScoreAfter: Number(attackerAfter.Score) || 0
      },
      Defender: {
        RoleId: bot.roleId,
        Name: bot.name || "",
        Power: defenderPower,
        ScoreBefore: defenderScoreBefore,
        ScoreAfter: Number(defenderAfter.Score) || 0
      },
      AttackerScoreChange: attackerDelta,
      DefenderScoreChange: defenderDelta,
      Rounds: [{
        Round: 1,
        AttackerPower: attackerPower,
        DefenderPower: defenderPower,
        Winner: win ? "Attacker" : "Defender"
      }]
    };
    let battleReport = "";
    try { battleReport = JSON.stringify(report); } catch (e) { battleReport = ""; }
    store.save();
    const out = [{
      name: "SCArenaAttackResp",
      obj: {
        Attacker: attackerAfter,
        Defender: defenderAfter,
        AttackerScoreChange: attackerDelta,
        DefenderScoreChange: defenderDelta,
        BattleReport: battleReport
      }
    }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  // ---- tower defence (progress + apprentice dispatch) ----
  CSQueryTDPassedBattleIdReq: function (ctx, body) {
    const s = store.get();
    const td = s.td || { passed: [1], dispatch: {} };
    return [{ name: "SCQueryTDPassedBattleIdResp", obj: { BattleId: td.passed || [] } }];
  },

  CSTowerDefenceDispatchApprenticeReq: function (ctx, body) {
    const s = store.get();
    const td = s.td || (s.td = { passed: [1], dispatch: {} });
    if (!td.dispatch || typeof td.dispatch !== "object") td.dispatch = {};
    if (body && !body.IsQuery) {
      const map = (body && body.DispatchMap) || {};
      Object.keys(map).forEach(function (k) {
        td.dispatch[k] = Number(map[k]) || 0;
      });
      store.save();
    }
    return [{ name: "SCTowerDefenceDispatchApprenticeResp", obj: { DispatchMap: td.dispatch || {} } }];
  },

  CSQueryAssistDetailReq: function (ctx, body) {
    const s = store.get();
    const targetId = Number(body && body.TargetRoleId) || 0;
    let st = s;
    if (targetId > 0 && targetId !== Number(s.player.roleId)) {
      const key = findSaveKeyByRoleId(targetId);
      const other = key ? store.peekSave(key) : null;
      if (other && other.player) st = other;
    }
    const p = st.player;
    const slg = st.slg || {};
    return [{
      name: "SCQueryAssistDetailResp",
      obj: {
        TargetRoleId: p.roleId,
        PosX: Number(slg.x) || 0,
        PosY: Number(slg.y) || 0,
        GuildId: st.guild ? st.guild.id : 0,
        GuildName: st.guild ? st.guild.name : "",
        RoleName: p.name,
        JulingLevel: (st.radar && st.radar.level) || 1,
        ArmyInfos: [],
        PlayerInfos: [],
        BattleFieldType: Number(body && body.BattleFieldType) || 0
      }
    }];
  },

  CSGetPetPatrolInfoReq: function (ctx, body) {
    return [{ name: "SCPetPatrolResp", obj: { Tasks: [], DispatchCount: 0, RemovedTaskIds: [] } }];
  },

  // ---- pets ----
  CSGetPetInfoReq: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCPetResp", obj: { Pets: petListObj(s) } }];
  },

  CSPetLevelUpReq: function (ctx, body) {
    const s = store.get();
    const petId = Number(body && body.PetId) || 0;
    const p = (s.pets || []).find(function (x) { return x.petId === petId; });
    if (p) {
      // 升级消耗与战力严格读 pet_tbpetlevel（按 pet.level_group 分组）。
      const cfg = config.petRow(petId);
      const group = cfg ? Number(cfg.level_group) : 0;
      const rows = group ? config.petLevelRows(group) : [];
      const next = rows.find(function (r) { return Number(r.level) === (Number(p.level) || 1) + 1; });
      if (next) {
        const costs = Array.isArray(next.cost) ? config.pairsToItems(next.cost) : [];
        const afford = costs.every(function (it) {
          return (Number(s.items[String(it.ItemId)]) || 0) >= Number(it.ItemNum);
        });
        if (afford && costs.length) {
          costs.forEach(function (it) {
            const key = String(it.ItemId);
            const left = (Number(s.items[key]) || 0) - Number(it.ItemNum);
            if (left > 0) s.items[key] = left; else delete s.items[key];
            progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
          });
          p.level = Number(next.level);
          p.power = Number(next.power) || p.power || 0;
          evaluateTasks(s);
          store.save();
        }
      }
    }
    return [
      { name: "SCPetLevelUpResp", obj: {} },
      { name: "SCPetResp", obj: { Pets: petListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSPetBreakthroughReq: function (ctx, body) {
    const s = store.get();
    const petId = Number(body && body.PetId) || 0;
    const p = (s.pets || []).find(function (x) { return x.petId === petId; });
    if (p) {
      const cfg = config.petRow(petId);
      const group = cfg ? Number(cfg.realm_group) || 0 : 0;
      const rows = (config.table("pet_tbpetrealm") || []).filter(function (r) {
        return Number(r.group_id) === group;
      }).sort(function (a, b) { return Number(a.realm_lv) - Number(b.realm_lv); });
      const next = rows.find(function (r) { return Number(r.realm_lv) === (Number(p.realm) || 1) + 1; });
      if (next && (Number(p.level) || 1) >= Number(next.lv)) {
        const costs = Array.isArray(next.cost) ? config.pairsToItems(next.cost) : [];
        const afford = costs.every(function (it) {
          return (Number(s.items[String(it.ItemId)]) || 0) >= Number(it.ItemNum);
        });
        if (afford && costs.length) {
          costs.forEach(function (it) {
            const key = String(it.ItemId);
            const left = (Number(s.items[key]) || 0) - Number(it.ItemNum);
            if (left > 0) s.items[key] = left; else delete s.items[key];
            progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
          });
          p.realm = Number(next.realm_lv);
          p.power = (Number(p.power) || 0) + (Number(next.power) || 0);
          p.realmAttrs = Array.isArray(next.attr) ? next.attr : (p.realmAttrs || []);
          evaluateTasks(s);
          store.save();
        }
      }
    }
    return [
      { name: "SCPetBreakthroughResp", obj: {} },
      { name: "SCPetResp", obj: { Pets: petListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSPetRefineReq: function (ctx, body) {
    const s = store.get();
    const petId = Number(body && body.PetId) || 0;
    const p = (s.pets || []).find(function (x) { return x.petId === petId; });
    if (p) {
      const advanced = !!(body && body.Advanced);
      const constRow = (config.table("pet_tbpetconstant") || [])[0] || {};
      const costPairs = advanced ? constRow.refine_special_cost : constRow.refine_normal_cost;
      const costs = Array.isArray(costPairs) ? config.pairsToItems(costPairs) : [];
      const afford = costs.every(function (it) {
        return (Number(s.items[String(it.ItemId)]) || 0) >= Number(it.ItemNum);
      });
      if (afford && costs.length) {
        costs.forEach(function (it) {
          const key = String(it.ItemId);
          const left = (Number(s.items[key]) || 0) - Number(it.ItemNum);
          if (left > 0) s.items[key] = left; else delete s.items[key];
          progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
        });
        const cfg = config.petRow(petId) || {};
        const dropGroup = advanced ? Number(cfg.refine_drop_special) || 0 : Number(cfg.refine_drop_normal) || 0;
        const drops = (config.table("pet_tbpetrefinedrop") || []).filter(function (r) {
          return Number(r.group_id) === dropGroup;
        });
        if (drops.length) {
          const row = drops[Math.floor(Math.random() * drops.length)];
          const weights = Array.isArray(row.weight) && row.weight.length ? row.weight : [1];
          const deltas = Array.isArray(row.attr_delta) && row.attr_delta.length ? row.attr_delta : [0];
          let totalW = weights.reduce(function (a, w) { return a + Math.max(0, Number(w) || 0); }, 0);
          let roll = Math.random() * (totalW || 1);
          let idx = 0;
          for (let i = 0; i < weights.length; i++) {
            roll -= Math.max(0, Number(weights[i]) || 0);
            if (roll <= 0) { idx = i; break; }
          }
          const delta = Number(deltas[Math.min(idx, deltas.length - 1)]) || 0;
          const attr = String(Number(row.attr) || 0);
          p.refine = p.refine || {};
          // Clamp per-attribute total into the configured refine range.
          const rangeRows = (config.table("pet_tbpetrefine") || []).filter(function (r) {
            return Number(r.group_id) === Number(cfg.refine_group);
          });
          let cap = 60;
          rangeRows.forEach(function (rr) {
            (Array.isArray(rr.range) ? rr.range : []).forEach(function (pair) {
              if (Array.isArray(pair) && String(Number(pair[0])) === attr) cap = Math.max(cap, Math.abs(Number(pair[1]) || 0));
            });
          });
          const nextVal = Math.max(-cap, Math.min(cap, (Number(p.refine[attr]) || 0) + delta));
          p.refine[attr] = nextVal;
        }
        evaluateTasks(s);
        store.save();
      }
    }
    return [
      { name: "SCPetRefineResp", obj: {} },
      { name: "SCPetResp", obj: { Pets: petListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSUpdatePetContractReq: function (ctx, body) {
    const s = store.get();
    const petId = Number(body && body.PetId) || 0;
    const p = (s.pets || []).find(function (x) { return x.petId === petId; });
    if (p && !p.contracted) {
      // Contracting is one-time; the client cannot inflate favorability or
      // repeat the contract gain by replaying the request.
      const constRow = (config.table("pet_tbpetconstant") || [])[0] || {};
      const gain = Math.max(0, Math.min(Number(constRow.pet_taming_intimacy) || 100, Number(body && body.FavorabilityGain) || 0));
      p.favorability = (Number(p.favorability) || 0) + gain;
      p.contracted = true;
      p.contractCount = Math.max(1, Number(p.contractCount) || 0);
      store.save();
    }
    const info = p || { petId: petId, favorability: 0, contracted: false, contractCount: 0 };
    return [{
      name: "SCUpdatePetContractResp",
      obj: {
        PetId: petId,
        Favorability: info.favorability || 0,
        Contracted: !!info.contracted,
        ContractCount: info.contractCount || 0
      }
    }];
  },

  // ---- apprentices / disciples ----
  CSApprenticeRecruitReq: function (ctx, body) {
    const s = store.get();
    const wantId = Number(body && body.ApprenticeId) || 0;
    const nowRecruit = Date.now();
    const scheduleChanged = normalizeRecruitSchedule(s, nowRecruit);
    if (scheduleChanged) store.save();
    // Recruiting from the spirit-root stele waiting pool (BuildingApprentices).
    if (Array.isArray(s.buildingApprentices)) {
      const ci = s.buildingApprentices.findIndex(function (x) { return Number(x.id) === wantId; });
      if (ci >= 0) {
        if ((s.apprentices || []).length >= apprenticeCapacity(s)) {
          return [
            { name: "SCApprenticeRecruitResp", obj: { ApprenticeId: 0, HashConverted: false, ConvertedItems: [] } },
            { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) }
          ];
        }
        const cand = s.buildingApprentices.splice(ci, 1)[0];
        cand.buildingId = 0;
        cand.createTime = cand.createTime || nowRecruit;
        if (!Array.isArray(s.apprentices)) s.apprentices = [];
        s.apprentices.push(cand);
        s.apprentices.sort(function (x, y) { return Number(x.id) - Number(y.id); });
        bumpCounter(s, "recruits", 1);
        bumpCounter(s, "recruitOrReject", 1);
        // Never immediately refill the waiting pool: the next batch only
        // arrives through the cooldown-gated CSQueryBuildingApprenticeReq path.
        // Whenever the pool becomes empty, always start a FULL fresh cooldown
        // from now (never leave a stale positive past deadline).
        resetRecruitDeadlineOnPoolEmpty(s, nowRecruit);
        const changedCand = evaluateTasks(s);
        store.save();
        const outCand = [
          { name: "SCApprenticeRecruitResp", obj: { ApprenticeId: cand.id, HashConverted: false, ConvertedItems: [] } },
          {
            name: "SCApprenticeUpdate",
            obj: {
              Apprentices: [apprenticeObj(cand)],
              RemovedBuildingApprentice: [Number(cand.id)],
              BuildingApprentices: [],
              BuildingLastCreateTime: recruitDeadlineForOutput(s)
            }
          }
        ];
        const pushCand = taskChangedPush(s, changedCand);
        if (pushCand) outCand.push(pushCand);
        return outCand;
      }
    }
    let a = (s.apprentices || []).find(function (x) { return Number(x.id) === wantId; });
    if (!a) {
      // Only waiting candidates (or already-owned disciples) can be recruited;
      // an unknown ApprenticeId must not fabricate a disciple.
      if (!(wantId > 0)) {
        return [
          { name: "SCApprenticeRecruitResp", obj: { ApprenticeId: 0, HashConverted: false, ConvertedItems: [] } },
          { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) }
        ];
      }
      return [
        { name: "SCApprenticeRecruitResp", obj: { ApprenticeId: 0, HashConverted: false, ConvertedItems: [] } },
        { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) }
      ];
    }
    const changed = evaluateTasks(s);
    if (changed.length) store.save();
    const out = [
      { name: "SCApprenticeRecruitResp", obj: { ApprenticeId: a.id, HashConverted: false, ConvertedItems: [] } },
      { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  // 灵根试炼“拒绝”：候补弟子直接移出候补池并计入招募/拒绝次数；已拥有弟子走遣散。
  CSApprenticeDismissReq: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.ApprenticeId) || 0;
    const bid = Number(body && body.BuildingId) || 0;
    const now = Date.now();
    const scheduleChanged = normalizeRecruitSchedule(s, now);
    let removedCand = false;
    let removedOwned = false;
    if (Array.isArray(s.buildingApprentices)) {
      const ci = s.buildingApprentices.findIndex(function (x) { return Number(x.id) === id; });
      if (ci >= 0) {
        s.buildingApprentices.splice(ci, 1);
        removedCand = true;
        bumpCounter(s, "recruitOrReject", 1);
      }
    }
    if (!removedCand && Array.isArray(s.apprentices)) {
      const oi = s.apprentices.findIndex(function (x) { return Number(x.id) === id; });
      if (oi >= 0) {
        s.apprentices.splice(oi, 1);
        (s.buildings || []).forEach(function (b) {
          if (Array.isArray(b.apprentices)) {
            b.apprentices = b.apprentices.filter(function (x) { return Number(x) !== id; });
          }
        });
        removedOwned = true;
      }
    }
    const cooldownChanged = removedCand ? resetRecruitDeadlineOnPoolEmpty(s, now) : false;
    const changed = evaluateTasks(s);
    if (removedCand || removedOwned || scheduleChanged || cooldownChanged) store.save(); else if (changed.length) store.save();
    const out = [
      { name: "SCApprenticeDismissResp", obj: { ApprenticeId: id, BuildingId: bid, RewardItems: [] } },
      {
        name: "SCApprenticeUpdate",
        obj: {
          Removed: removedOwned ? [id] : [],
          RemovedBuildingApprentice: removedCand ? [id] : [],
          BuildingApprentices: [],
          BuildingLastCreateTime: recruitDeadlineForOutput(s)
        }
      }
    ];
    if (removedOwned) out.push({ name: "SCBuildingInfoV2", obj: buildingInfoObj(s) });
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSApprenticeBatchDismissReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const scheduleChanged = normalizeRecruitSchedule(s, now);
    const ids = Array.from(new Set(((body && body.ApprenticeIds) || []).map(Number).filter(function (n) { return n > 0; })));
    const removedCandIds = [];
    const removedOwnedIds = [];
    ids.forEach(function (id) {
      if (Array.isArray(s.buildingApprentices)) {
        const ci = s.buildingApprentices.findIndex(function (x) { return Number(x.id) === id; });
        if (ci >= 0) {
          s.buildingApprentices.splice(ci, 1);
          bumpCounter(s, "recruitOrReject", 1);
          removedCandIds.push(id);
          return;
        }
      }
      if (Array.isArray(s.apprentices)) {
        const oi = s.apprentices.findIndex(function (x) { return Number(x.id) === id; });
        if (oi >= 0) {
          s.apprentices.splice(oi, 1);
          (s.buildings || []).forEach(function (b) {
            if (Array.isArray(b.apprentices)) {
              b.apprentices = b.apprentices.filter(function (x) { return Number(x) !== id; });
            }
          });
          removedOwnedIds.push(id);
        }
      }
    });
    const cooldownChanged = removedCandIds.length ? resetRecruitDeadlineOnPoolEmpty(s, now) : false;
    const changed = evaluateTasks(s);
    if (removedCandIds.length || removedOwnedIds.length || scheduleChanged || cooldownChanged) store.save(); else if (changed.length) store.save();
    const out = [
      { name: "SCApprenticeBatchDismissResp", obj: { RewardItems: [] } },
      {
        name: "SCApprenticeUpdate",
        obj: {
          Removed: removedOwnedIds,
          RemovedBuildingApprentice: removedCandIds,
          BuildingApprentices: [],
          BuildingLastCreateTime: recruitDeadlineForOutput(s)
        }
      }
    ];
    if (removedOwnedIds.length) out.push({ name: "SCBuildingInfoV2", obj: buildingInfoObj(s) });
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSApprenticeAddExpReq: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.ApprenticeId) || 0;
    const a = (s.apprentices || []).find(function (x) { return Number(x.id) === id; });
    if (a) {
      const costList = Array.isArray(body && body.CostItems) ? body.CostItems : [];
      // Exp only comes from consumed 修为丹 items (func_type=100); an empty or
      // unaffordable CostItems list yields no progress.
      const needed = {};
      let gained = 0;
      let valid = costList.length > 0;
      costList.forEach(function (it) {
        const iid = Number(it && it.ItemId) || 0;
        const cnt = Math.floor(Number(it && it.Count) || 0);
        const cfg = itemConfigById(iid);
        if (!(iid > 0) || !(cnt > 0) || !cfg || Number(cfg.func_type) !== 100) { valid = false; return; }
        needed[iid] = (needed[iid] || 0) + cnt;
        gained += cnt * (Number(Array.isArray(cfg.func_params) ? cfg.func_params[0] : 0) || 100);
      });
      if (valid && gained > 0) {
        const afford = Object.keys(needed).every(function (k) {
          return (Number(s.items[k]) || 0) >= needed[k];
        });
        if (afford) {
          Object.keys(needed).forEach(function (k) {
            const left = (Number(s.items[k]) || 0) - needed[k];
            if (left > 0) s.items[k] = left; else delete s.items[k];
            progressTrack.trackItemSpent(s, k, needed[k]);
          });
          const jrow = (config.table("disciple_tbdisciplejingjie") || []).find(function (r) { return Number(r.id) === Number(a.realm); });
          const cap = jrow ? Math.max(0, Number(jrow.exp) || 0) : 0;
          a.exp = Math.min(cap || (Number(a.exp) || 0) + gained, (Number(a.exp) || 0) + gained);
          evaluateTasks(s);
          store.save();
        }
      }
    }
    return [
      { name: "SCApprenticeAddExpResp", obj: { ApprenticeId: id } },
      { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSApprenticeRealmUpReq: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.ApprenticeId) || 0;
    const a = (s.apprentices || []).find(function (x) { return Number(x.id) === id; });
    let ok = false;
    if (a) {
      const rows = config.table("disciple_tbdisciplejingjie") || [];
      const cur = rows.find(function (r) { return Number(r.id) === Number(a.realm); });
      const needExp = cur ? Number(cur.exp) || 0 : 0;
      if (cur && (Number(a.exp) || 0) >= needExp) {
        const next = rows.find(function (r) {
          return Number(r.jingjie_group) === Number(cur.jingjie_group) && Number(r.lvl) === Number(cur.lvl) + 1;
        });
        if (next) {
          const oldRealm = Number(a.realm);
          a.realm = Number(next.id);
          a.exp = Math.max(0, (Number(a.exp) || 0) - needExp);
          ok = true;
          if (!Array.isArray(s.apprenticeRealmChanges)) s.apprenticeRealmChanges = [];
          s.apprenticeRealmChanges.push({ ApprenticeId: Number(a.id), OldRealm: oldRealm, NewRealm: Number(next.id) });
          if (s.apprenticeRealmChanges.length > 100) s.apprenticeRealmChanges = s.apprenticeRealmChanges.slice(-100);
          evaluateTasks(s);
          store.save();
        }
      }
    }
    return [
      { name: "SCApprenticeRealmUpResp", obj: { ApprenticeId: id, Succeed: ok } },
      { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) }
    ];
  },

  CSApprenticeUpdateReq: function (ctx, body) {
    const s = store.get();
    const map = (body && body.ApprenticeStatusMap) || {};
    const validIds = new Set((s.apprentices || []).map(function (a) { return Number(a.id); }));
    let changed = false;
    Object.keys(map).forEach(function (k) {
      const id = Number(k);
      if (!validIds.has(id)) return;
      const a = (s.apprentices || []).find(function (x) { return Number(x.id) === id; });
      if (!a) return;
      a.status = Number(map[k]) || 0;
      changed = true;
    });
    if (changed) {
      evaluateTasks(s);
      store.save();
    }
    return [
      { name: "SCApprenticeUpdateResp", obj: {} },
      { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) }
    ];
  },

  // 灵根碑测试：先抽一个新灵根属性作为预览，确认后替换原属性（任务 30014 计数）。
  CSDrawApprenticeAttr: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.Id) || 0;
    const a = (s.apprentices || []).find(function (x) { return Number(x.id) === id; });
    if (!a) return [{ name: "SCDrawApprenticeAttr", obj: { Id: id } }];
    // Drawing requires the configured 洗髓丹 cost (constant.discple_xisui_num).
    const xisuiCfg = config.constant().discple_xisui_num;
    const xisuiId = Array.isArray(xisuiCfg) ? Number(xisuiCfg[0]) || 1236 : 1236;
    const xisuiCount = Array.isArray(xisuiCfg) ? Math.max(1, Number(xisuiCfg[1]) || 1) : 1;
    if ((Number(s.items[String(xisuiId)]) || 0) < xisuiCount) {
      return [
        { name: "SCDrawApprenticeAttr", obj: { Id: id } },
        { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) }
      ];
    }
    s.items[String(xisuiId)] = Number(s.items[String(xisuiId)]) - xisuiCount;
    if (!s.items[String(xisuiId)]) delete s.items[String(xisuiId)];
    progressTrack.trackItemSpent(s, xisuiId, xisuiCount);
    if (!Array.isArray(a.attrs)) a.attrs = [];
    const rows = config.table("disciple_tbdiscipleattr") || [];
    const attrIds = rows.map(function (r) { return Number(r.id); }).filter(function (n) { return n > 0; });
    const indexes = Array.isArray(body && body.AttrIndex) && body.AttrIndex.length
      ? body.AttrIndex.map(Number).filter(function (n) { return n >= 0 && n < a.attrs.length; })
      : a.attrs.map(function (_, i) { return i; });
    if (!a.xisuiResult || typeof a.xisuiResult !== "object") a.xisuiResult = {};
    indexes.forEach(function (idx) {
      if (!attrIds.length) return;
      const pick = attrIds[Math.floor(Math.random() * attrIds.length)];
      a.xisuiResult[idx] = pick;
    });
    bumpCounter(s, "linggen", 1);
    store.save();
    const changed = evaluateTasks(s);
    if (changed.length) store.save();
    const out = [
      { name: "SCDrawApprenticeAttr", obj: { Id: id } },
      { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSChangeApprenticeAttr: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.Id) || 0;
    const a = (s.apprentices || []).find(function (x) { return Number(x.id) === id; });
    if (a && body && body.ChangeOption && typeof body.ChangeOption === "object") {
      if (!Array.isArray(a.attrs)) a.attrs = [];
      const result = (a.xisuiResult && typeof a.xisuiResult === "object") ? a.xisuiResult : {};
      let changedAny = false;
      Object.keys(body.ChangeOption).forEach(function (k) {
        if (!body.ChangeOption[k]) return;
        const idx = Number(k);
        const replacement = result[idx] && Number(result[idx]);
        if (Number.isFinite(idx) && idx >= 0 && idx < a.attrs.length && replacement) {
          a.attrs[idx] = replacement;
          delete result[idx];
          changedAny = true;
        }
      });
      // Only the confirmed entries leave the preview; unconfirmed options stay.
      a.xisuiResult = result;
      if (changedAny) {
        evaluateTasks(s);
        store.save();
      }
    }
    const changed = evaluateTasks(s);
    if (changed.length) store.save();
    const out = [
      { name: "SCChangeApprenticeAttr", obj: { Id: id } },
      { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSQueryBuildingApprenticeReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const recruit = syncRecruitCandidates(s, now);
    if (recruit.changed) store.save();
    // SCQueryBuildingApprenticeResp 本身是空消息，派驻关系统一由
    // SCMBuildingInfoV2.Buildings[].Apprentice 下发。刷新出的新候选先通过
    // SCApprenticeUpdate 增量下发（客户端 append + 刷新地图/面板），再以
    // SCApprenticeInfo 全量对齐，避免重复 add。
    // 无条件下发 SCApprenticeUpdate：客户端靠 APPRENTICE.UPDATE 重排冷却定时器；
    // 若因客户端 ServerTime 略超前服务器而在冷却边界查到 added=[] 却不回
    // SCApprenticeUpdate，客户端的倒计时定时器会被清空且不再自动查询。
    const out = [
      { name: "SCQueryBuildingApprenticeResp", obj: {} },
      { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) },
      {
        name: "SCApprenticeUpdate",
        obj: {
          Apprentices: [],
          Removed: [],
          RemovedBuildingApprentice: [],
          BuildingApprentices: recruit.added.map(apprenticeObj),
          BuildingLastCreateTime: recruitDeadlineForOutput(s)
        }
      },
      { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) }
    ];
    return out;
  },

  // One-click dispatch ("一键派遣") sends the whole assignment map here.
  // Without this handler the generic fallback returned an empty success while
  // leaving s.apprentices[].buildingId and building.Apprentice untouched, so
  // task 32107 (station a disciple at the spirit mine) could never complete.
  CSApprenticeBatchDispatchReq: function (ctx, body) {
    const s = store.get();
    const entries = Array.isArray(body && body.DispatchedApprentices) ? body.DispatchedApprentices : [];
    const validIds = new Set((s.apprentices || []).map(function (a) { return Number(a.id); }));
    let touched = false;
    entries.forEach(function (entry) {
      const bid = Number(entry && entry.BuildingId) || 0;
      const b = (s.buildings || []).find(function (x) { return Number(x.id) === bid; });
      if (!b) return;
      const rawIds = ((entry && entry.ApprenticeIds) || []).map(Number).filter(function (id) { return id > 0; });
      let ids = Array.from(new Set(rawIds.filter(function (id) { return validIds.has(id); })));
      const sys = config.buildingSystem(bid);
      const cap = sys ? (Number(sys.dizi_num) || 0) : 0;
      // A building that appoints no disciples (dizi_num=0) cannot receive any;
      // and a list made only of invalid ids must leave existing assignments alone.
      if (sys && cap <= 0 && ids.length > 0) return;
      if (rawIds.length > 0 && ids.length === 0) return;
      if (cap > 0 && ids.length > cap) ids = ids.slice(0, cap);
      // A disciple can only be stationed in one building. 被调走的弟子在其它建筑
      // 原槽位置 0（不能 filter 压缩，否则其它槽位下标会前移、WorkingPosIndex 错位）。
      (s.buildings || []).forEach(function (other) {
        if (!Array.isArray(other.apprentices)) other.apprentices = [];
        if (Number(other.id) !== bid) {
          other.apprentices = other.apprentices.map(function (id) {
            return ids.indexOf(Number(id)) >= 0 ? 0 : id;
          });
        }
      });
      b.apprentices = ids;
      touched = true;
    });
    // Rebuild every disciple's buildingId from the authoritative building lists
    // so emptied buildings release their former apprentices. 保留各建筑已有槽位
    // 下标（无效/重复项置 0 而非 filter 压缩），避免一键派遣把其它建筑的
    // WorkingPosIndex 前移。
    const assigned = new Map();
    (s.buildings || []).forEach(function (b) {
      if (!Array.isArray(b.apprentices)) b.apprentices = [];
      b.apprentices = b.apprentices.map(function (id) {
        const n = Number(id) || 0;
        if (n > 0 && validIds.has(n) && !assigned.has(n)) {
          assigned.set(n, Number(b.id));
          return n;
        }
        return 0;
      });
      while (b.apprentices.length > 0 && Number(b.apprentices[b.apprentices.length - 1]) === 0) {
        b.apprentices.pop();
      }
    });
    (s.apprentices || []).forEach(function (a) {
      a.buildingId = assigned.get(Number(a.id)) || 0;
    });
    if (touched) store.save();
    const changed = evaluateTasks(s);
    if (changed.length) store.save();
    const out = [
      // 先下发建筑/弟子快照，再下发主响应：客户端收到 SCApprenticeBatchDispatchResp
      // 会立即 emit APPRENTICE.BATCH_DISPATCH 刷新委任界面，若快照帧排在后面，
      // 刷新时读到的仍是旧 BuildingData / DiscipleInfoData（需重开或刷新才显示）。
      { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) },
      { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) },
      { name: "SCApprenticeBatchDispatchResp", obj: {} }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSBuildingChangeApprenticeV2: function (ctx, body) {
    const s = store.get();
    const b = body || {};
    const buildingId = Number(b.BuildingId) || 0;
    const exchangeB1 = Number(b.ExchangeBuildingId1) || 0;
    const exchangeIdx1 = Number(b.ExchangeIndex1);
    const exchangeB2 = Number(b.ExchangeBuildingId2) || 0;
    const exchangeIdx2 = Number(b.ExchangeIndex2);
    const validIds = new Set((s.apprentices || []).map(function (a) { return Number(a.id); }));
    const touched = new Set();
    let moved = false;

    function trimTrailingZeros(list) {
      while (list.length > 0 && (Number(list[list.length - 1]) || 0) === 0) list.pop();
      return list;
    }
    function removeIdsFromAll(ids) {
      if (!ids || !ids.size) return;
      (s.buildings || []).forEach(function (bb) {
        if (!Array.isArray(bb.apprentices)) { bb.apprentices = []; return; }
        bb.apprentices = trimTrailingZeros(bb.apprentices.map(function (id) {
          const n = Number(id) || 0;
          return n > 0 && ids.has(n) ? 0 : id;
        }));
      });
    }
    function rebuildBuildingAssignments() {
      const assigned = new Map();
      (s.buildings || []).forEach(function (bb) {
        if (!Array.isArray(bb.apprentices)) bb.apprentices = [];
        bb.apprentices.forEach(function (id) {
          const n = Number(id) || 0;
          if (n > 0 && validIds.has(n) && !assigned.has(n)) assigned.set(n, Number(bb.id));
        });
      });
      (s.apprentices || []).forEach(function (a) {
        a.buildingId = assigned.get(Number(a.id)) || 0;
      });
    }

    // 交换/替换已在其它建筑工作的弟子：客户端 DiscipleDispatchListItem 在目标弟子
    // 已有 WorkingBuildingID 时只发送 Exchange* 字段（无 BuildingId/Apprentices）。
    if (exchangeB1 > 0 && exchangeB2 > 0 &&
        Number.isFinite(exchangeIdx1) && Number.isFinite(exchangeIdx2) &&
        exchangeIdx1 >= 0 && exchangeIdx2 >= 0) {
      const b1 = (s.buildings || []).find(function (x) { return Number(x.id) === exchangeB1; });
      const b2 = (s.buildings || []).find(function (x) { return Number(x.id) === exchangeB2; });
      const i1 = Math.floor(exchangeIdx1);
      const i2 = Math.floor(exchangeIdx2);
      if (b1 && b2 && (exchangeB1 !== exchangeB2 || i1 !== i2)) {
        const sys1 = config.buildingSystem(exchangeB1);
        const sys2 = config.buildingSystem(exchangeB2);
        const cap1 = sys1 ? (Number(sys1.dizi_num) || 0) : 0;
        const cap2 = sys2 ? (Number(sys2.dizi_num) || 0) : 0;
        if ((cap1 <= 0 || i1 < cap1) && (cap2 <= 0 || i2 < cap2)) {
          if (!Array.isArray(b1.apprentices)) b1.apprentices = [];
          if (!Array.isArray(b2.apprentices)) b2.apprentices = [];
          const raw1 = Number(b1.apprentices[i1]) || 0;
          const raw2 = Number(b2.apprentices[i2]) || 0;
          const id1 = raw1 > 0 && validIds.has(raw1) ? raw1 : 0;
          const id2 = raw2 > 0 && validIds.has(raw2) ? raw2 : 0;
          if (id1 !== id2) {
            const movedIds = new Set();
            if (id1 > 0) movedIds.add(id1);
            if (id2 > 0) movedIds.add(id2);
            removeIdsFromAll(movedIds);
            while (b1.apprentices.length <= i1) b1.apprentices.push(0);
            while (b2.apprentices.length <= i2) b2.apprentices.push(0);
            b1.apprentices[i1] = id2;
            b2.apprentices[i2] = id1;
            trimTrailingZeros(b1.apprentices);
            trimTrailingZeros(b2.apprentices);
            rebuildBuildingAssignments();
            touched.add(exchangeB1);
            touched.add(exchangeB2);
            moved = true;
          }
        }
      }
    }

    // 单人派遣/撤回：Apprentices 是按槽位下标的数组（0 表示空槽），保留槽位位置，
    // 避免 WorkingPosIndex 前移导致客户端 4 个槽位显示错位。
    if (!moved && buildingId > 0 && Array.isArray(b.Apprentices)) {
      const target = (s.buildings || []).find(function (x) { return Number(x.id) === buildingId; });
      if (target) {
        const sys = config.buildingSystem(buildingId);
        const cap = sys ? (Number(sys.dizi_num) || 0) : 0;
        const raw = b.Apprentices.map(Number);
        const limit = cap > 0 ? Math.min(raw.length, cap) : raw.length;
        const seen = new Set();
        const slots = [];
        for (let i = 0; i < limit; i++) {
          const n = raw[i];
          if (n > 0 && validIds.has(n) && !seen.has(n)) {
            seen.add(n);
            slots.push(n);
          } else {
            slots.push(0);
          }
        }
        trimTrailingZeros(slots);
        removeIdsFromAll(seen);
        target.apprentices = slots;
        rebuildBuildingAssignments();
        touched.add(buildingId);
        moved = true;
      }
    }
    if (moved) store.save();
    const changed = evaluateTasks(s);
    if (changed.length) store.save();
    const buildingIds = Array.from(touched).filter(function (id) { return id > 0; });
    const out = [
      // 状态快照必须先于主响应下发：客户端收到 SCBuildingChangeApprenticeV2 即 emit
      // BUILD_INFO.APPRENTICE_UPDATE，排在后面的 SCBuildingInfoV2/SCApprenticeInfo
      // 会导致事件刷新读到旧数据、派遣结果不立即显示。
      { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) },
      { name: "SCApprenticeInfo", obj: apprenticeInfoObj(s) },
      { name: "SCBuildingChangeApprenticeV2", obj: { BuildingIds: buildingIds } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  // ---- 跨服 GVG 世界映射 / 城池 / 提醒 ----
  CSQueryServerGvgWorldMapper: function (ctx, body) {
    const map = {};
    for (let sid = 1; sid <= 10; sid++) map[sid] = sid;
    return [{ name: "SCQueryServerGvgWorldMapper", obj: { Map: map } }];
  },

  CSQuerySlgGvgGuildInfoReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild || null;
    const entries = realGuildEntries();
    const mine = g ? entries.find(function (x) { return x.guildId === Number(g.id); }) : null;
    return [{
      name: "SCQuerySlgGvgGuildInfoResp",
      obj: {
        GuildInfo: {
          Name: g ? (g.name || "") : "",
          FlagId: Number(g && g.flagId) || 1,
          FlagColorId: Number(g && g.flagColor) || 0,
          Level: Number(g && g.level) || 1,
          RemainDeclareCount: 3,
          GuildId: g ? Number(g.id) || 0 : 0,
          DeclaredBuildingInfoList: [],
          RemainDeclareRecoverSec: 0,
          GuildSect: 1,
          GuildBannerColor: 0
        },
        BeDeclareInfo: {}
      }
    }];
  },

  CSQueryGvgRoleCityInfoReq: function (ctx, body) {
    const s = store.get();
    const selfId = Number(s.player.roleId);
    const targetId = Number(body && body.TargetRoleId) || selfId;
    const entry = targetId === selfId ? { state: s, roleId: selfId } : realRoleById(targetId);
    const st = entry && entry.state ? entry.state : s;
    if (st === s) {
      slgCityHpState(s);
      store.save();
    } else if (targetId > 0) {
      applyToOtherPlayer(targetId, function (ts) { slgCityHpState(ts); });
    }
    const payload = gvgRoleCityInfoObj(st, targetId);
    return [{ name: "SCQueryGvgRoleCityInfoResp", obj: payload }];
  },

  CSQueryGvgAttackedAlertInfosReq: function (ctx, body) {
    const s = store.get();
    const lists = gvgAlertListsForRole(s);
    if (!s.slg || typeof s.slg !== "object") s.slg = ensureSlg(s);
    s.slg.lastGvgAlertQueryAt = Date.now();
    store.save();
    return [{
      name: "SCGvgAttackedAlertInfosNtf",
      obj: { SelfRelateInfos: lists.SelfRelateInfos, AllienceInfos: lists.AllienceInfos }
    }];
  },

  CSFetchGvGBubbleInfoReq: function (ctx, body) {
    return [{ name: "SCFetchGvGBubbleInfoResp", obj: { MingxiaoInfos: [], ThroneBossInfo: {} } }];
  },

  // ---- 王座（跨服王座 / 国王任命） ----
  CSSlgQueryThroneInfo: function (ctx, body) {
    const s = store.get();
    return [{
      name: "SCSlgQueryThroneInfo",
      obj: { ThroneStatusInfo: throneStatusObj(s.player.serverId, s.player.serverId), CrossMatchInfo: throneCrossMatchObj() }
    }];
  },

  CSSlgQueryThroneInfoAssignVwid: function (ctx, body) {
    const s = store.get();
    const vwid = Number(body && body.Vwid) || Number(s.player.serverId) || 1;
    return [{
      name: "SCSlgQueryThroneInfoAssignVwid",
      obj: { ThroneStatusInfo: throneStatusObj(s.player.serverId, vwid), CrossMatchInfo: throneCrossMatchObj() }
    }];
  },

  CSSlgQueryThroneNodeInfo: function (ctx, body) {
    const s = store.get();
    return [{
      name: "SCSlgQueryThroneNodeInfo",
      obj: { ThroneNodeInfo: throneThroneNodeObj(s, Number(s.player.serverId) || 1) }
    }];
  },

  CSGetThroneNearValidCityPositionReq: function (ctx, body) {
    const s = store.get();
    const slg = s.slg || {};
    const vwid = Number(body && body.Vwid) || Number(s.player.serverId) || 1;
    const size = config.slgMapSize(2);
    const x = Math.max(1, Math.min(size.width - 1, (Number(slg.homeX) || 15) + 2));
    const y = Math.max(1, Math.min(size.height - 1, (Number(slg.homeY) || 15) + 2));
    return [{ name: "SCGetThroneNearValidCityPositionResp", obj: { Pos: { X: x, Y: y, Vwid: vwid } } }];
  },

  CSSlgQueryThroneKingManagerInfo: function (ctx, body) {
    const s = store.get();
    const ws = world.data().throne;
    const sid = Number(body && body.Vwid) || Number(s.player.serverId) || 1;
    const totals = serverTotals();
    const info = totals.byServer[sid === 2 ? 2 : 1] || {};
    const guild = info.topGuild || null;
    const curInfoMap = {};
    Object.keys(ws.offices || {}).forEach(function (rid) {
      const rec = ws.offices[rid] || {};
      const entry = realRoleById(Number(rid));
      if (!entry) return;
      curInfoMap[Number(rec.officeId) || 0] = roleCardFromEntry(entry, rec.officeId, rec.startMs, rec.endMs);
    });
    const autoApprove = {};
    Object.keys(ws.autoApprove || {}).forEach(function (k) { autoApprove[Number(k)] = Number(ws.autoApprove[k]) || 0; });
    return [{
      name: "SCSlgQueryThroneKingManagerInfo",
      obj: {
        OccupyGuildInfo: guild ? guildEntrySimple(guild, sid) : null,
        KingNotice: ws.notices[String(sid)] || "",
        GuildTotalCp: guild ? Number(guild.combat) || 0 : 0,
        CurInfoMap: curInfoMap,
        KingRewardCntMap: {},
        AutoTakeTimeIdx: Number(ws.autoTakeTimeIdx) || 0,
        CrossThroneOfficerExpireSec: Math.floor(Date.now() / 1000) + 86400,
        CrossInvadeInfoMap: {},
        CrossThroneInvadeVwid: sid === 1 ? 2 : 1,
        AutoApproveMap: autoApprove
      }
    }];
  },

  CSSlgThroneKingApplyOfficeId: function (ctx, body) {
    const s = store.get();
    const ws = world.data().throne;
    const officeId = Number(body && body.OfficeId) || 0;
    const rid = Number(s.player.roleId);
    const now = Date.now();
    ws.pendingApply[String(rid)] = { officeId: officeId, applyMs: now };
    world.save();
    return [{ name: "SCSlgThroneKingApplyOfficeId", obj: { OfficeId: officeId, ApplyMs: now } }];
  },

  CSSlgThroneKingApproveApply: function (ctx, body) {
    const ws = world.data().throne;
    const roleId = Number(body && body.RoleId) || 0;
    const officeId = Number(body && body.OfficeId) || 0;
    const key = String(roleId);
    if (roleId > 0 && officeId > 0) {
      const rec = ws.pendingApply[key] || { applyMs: Date.now() };
      const now = Date.now();
      ws.offices[key] = { officeId: officeId, startMs: now, endMs: now + 86400 * 1000 };
      delete ws.pendingApply[key];
      ws.history.push({ roleId: roleId, officeId: officeId, ts: now, action: "approve" });
      if (ws.history.length > 100) ws.history = ws.history.slice(-100);
      world.save();
      if (ctx && typeof ctx.pushToRole === "function") {
        ctx.pushToRole(roleId, [{ name: "SCSelfObtainThroneOfficeNtf", obj: { OfficeId: officeId } }]);
      }
    }
    return [{ name: "SCSlgThroneKingApproveApply", obj: {} }];
  },

  CSSlgThroneKingRefuseApply: function (ctx, body) {
    const ws = world.data().throne;
    const roleId = Number(body && body.RoleId) || 0;
    if (roleId > 0) { delete ws.pendingApply[String(roleId)]; world.save(); }
    return [{ name: "SCSlgThroneKingRefuseApply", obj: {} }];
  },

  CSSlgThroneKingSetNotice: function (ctx, body) {
    const s = store.get();
    const ws = world.data().throne;
    ws.notices[String(Number(s.player.serverId) || 1)] = String((body && body.Content) || "").slice(0, 200);
    world.save();
    return [{ name: "SCSlgThroneKingSetNotice", obj: {} }];
  },

  CSSlgThroneKingQueryApplyList: function (ctx, body) {
    const ws = world.data().throne;
    const officeId = Number(body && body.OfficeId) || 0;
    const list = [];
    Object.keys(ws.pendingApply || {}).forEach(function (rid) {
      const rec = ws.pendingApply[rid] || {};
      if (officeId > 0 && Number(rec.officeId) !== officeId) return;
      const entry = realRoleById(Number(rid));
      if (entry) list.push(roleCardFromEntry(entry, rec.officeId, rec.applyMs, 0));
    });
    return [{ name: "SCSlgThroneKingQueryApplyList", obj: { InfoList: list, OfficeId: officeId } }];
  },

  CSSlgThroneKingQueryAutoList: function (ctx, body) {
    const s = store.get();
    const ws = world.data().throne;
    const officeId = Number(body && body.OfficeId) || 0;
    const list = [];
    Object.keys(ws.offices || {}).forEach(function (rid) {
      const rec = ws.offices[rid] || {};
      if (officeId > 0 && Number(rec.officeId) !== officeId) return;
      const entry = realRoleById(Number(rid));
      if (entry) list.push(roleCardFromEntry(entry, rec.officeId, rec.startMs, rec.endMs));
    });
    const selfKey = String(s.player.roleId);
    const pending = ws.pendingApply[selfKey] || {};
    return [{
      name: "SCSlgThroneKingQueryAutoList",
      obj: {
        InfoList: list,
        OfficeId: officeId,
        NowCardInfo: null,
        SelfApplyOfficeId: Number(pending.officeId) || 0,
        ApplyListCnt: Object.keys(ws.pendingApply || {}).length,
        SelfAllowApplyMs: 0,
        SelfPendingOfficerId: Number(pending.officeId) || 0
      }
    }];
  },

  CSSlgThroneKingQueryRoleCacheList: function (ctx, body) {
    const s = store.get();
    const sid = Number(s.player.serverId) || 1;
    const infoList = realRoleEntries().filter(function (r) { return r.serverId === sid; }).slice(0, 100).map(function (r) {
      return { RoleInfo: roleSimpleStruct(r.state, false), IsOnline: false };
    });
    return [{ name: "SCSlgThroneKingQueryRoleCacheList", obj: { InfoList: infoList } }];
  },

  CSSlgThroneKingQueryRoleCacheSearch: function (ctx, body) {
    const s = store.get();
    const prefix = String((body && body.NamePrefix) || "");
    const sid = Number(s.player.serverId) || 1;
    const infoList = realRoleEntries().filter(function (r) {
      return r.serverId === sid && (!prefix || (r.name || "").indexOf(prefix) >= 0);
    }).slice(0, 50).map(function (r) {
      return { RoleInfo: roleSimpleStruct(r.state, false), IsOnline: false };
    });
    return [{ name: "SCSlgThroneKingQueryRoleCacheSearch", obj: { InfoList: infoList } }];
  },

  CSSlgThroneKingSetOfficeId: function (ctx, body) {
    const ws = world.data().throne;
    const roleId = Number(body && body.RoleId) || 0;
    const officeId = Number(body && body.OfficeId) || 0;
    if (roleId > 0 && officeId > 0) {
      const now = Date.now();
      ws.offices[String(roleId)] = { officeId: officeId, startMs: now, endMs: now + 86400 * 1000 };
      delete ws.pendingApply[String(roleId)];
      ws.history.push({ roleId: roleId, officeId: officeId, ts: now, action: "set" });
      if (ws.history.length > 100) ws.history = ws.history.slice(-100);
      world.save();
      if (ctx && typeof ctx.pushToRole === "function") {
        ctx.pushToRole(roleId, [{ name: "SCSelfObtainThroneOfficeNtf", obj: { OfficeId: officeId } }]);
      }
    }
    return [{ name: "SCSlgThroneKingSetOfficeId", obj: {} }];
  },

  CSSlgThroneKingCancelOfficeId: function (ctx, body) {
    const ws = world.data().throne;
    const roleId = Number(body && body.RoleId) || 0;
    if (roleId > 0) {
      const rec = ws.offices[String(roleId)];
      delete ws.offices[String(roleId)];
      if (rec) {
        ws.history.push({ roleId: roleId, officeId: rec.officeId, ts: Date.now(), action: "cancel" });
        if (ws.history.length > 100) ws.history = ws.history.slice(-100);
      }
      world.save();
    }
    return [{ name: "SCSlgThroneKingCancelOfficeId", obj: {} }];
  },

  CSSlgThroneKingCancelPendingOfficeRoleId: function (ctx, body) {
    const ws = world.data().throne;
    const roleId = Number(body && body.OpRoleId) || 0;
    if (roleId > 0) { delete ws.pendingApply[String(roleId)]; world.save(); }
    return [{ name: "SCSlgThroneKingCancelPendingOfficeRoleId", obj: {} }];
  },

  CSSlgThroneKingSetAutoApprove: function (ctx, body) {
    const ws = world.data().throne;
    const officeId = Number(body && body.OfficeId) || 0;
    const flag = Number(body && body.Flag) || 0;
    ws.autoApprove[String(officeId)] = flag;
    world.save();
    return [{ name: "SCSlgThroneKingSetAutoApprove", obj: {} }];
  },

  CSSlgThroneKingSetAutoOfficeTime: function (ctx, body) {
    const ws = world.data().throne;
    ws.autoTakeTimeIdx = Number(body && body.TimeIdx) || 0;
    world.save();
    return [{ name: "SCSlgThroneKingSetAutoOfficeTime", obj: {} }];
  },

  CSSlgThroneKingCancelAutoOffice: function (ctx, body) {
    const ws = world.data().throne;
    ws.autoTakeTimeIdx = 0;
    world.save();
    return [{ name: "SCSlgThroneKingCancelAutoOffice", obj: {} }];
  },

  CSSlgThroneKingTakeKingReward: function (ctx, body) {
    const s = store.get();
    const ws = world.data().throne;
    const rid = String(s.player.roleId);
    const items = [];
    if (!ws.kingRewardTaken[rid]) {
      const rows = config.rawTable("gvg_government_tbgovernmentreward") || [];
      const row = rows[0];
      if (row) {
        addRewardPairs(s, row.reward || [], items);
        ws.kingRewardTaken[rid] = 1;
        world.save();
        store.save();
      }
    }
    const out = [{ name: "SCSlgThroneKingTakeKingReward", obj: { Items: items } }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSSlgThroneKingQueryKingRewardInfo: function (ctx, body) {
    const s = store.get();
    const sid = Number(s.player.serverId) || 1;
    const roles = realRoleEntries().filter(function (r) { return r.serverId === sid; }).slice(0, 20);
    return [{
      name: "SCSlgThroneKingQueryKingRewardInfo",
      obj: {
        RoleInfo: roles.map(function (r) { return roleSimpleStruct(r.state, false); }),
        KingRewardCntMap: {}
      }
    }];
  },

  CSSlgThroneKingSendKingReward: function (ctx, body) {
    const s = store.get();
    const ws = world.data().throne;
    const ids = (Array.isArray(body && body.RoleIdList) ? body.RoleIdList : []).map(Number);
    const cfgId = Number(body && body.RewardCfgId) || 0;
    const row = (config.rawTable("gvg_government_tbgovernmentreward") || []).find(function (r) { return Number(r.reward_id) === cfgId; }) || null;
    const items = row ? config.pairsToItems(row.reward || []) : [];
    ids.forEach(function (rid) {
      if (!rid) return;
      const info = findSaveKeyByRoleId(rid);
      if (info) {
        let recvFrames = [];
        store.runWithSave(info, function () {
          const st = store.get();
          if (!st) return;
          const hudBefore = hudSnapshot(st);
          const oldAppIds = new Set((st.apprentices || []).map(function (a) { return Number(a && a.id) || 0; }));
          items.forEach(function (it) { addItem(st, it.ItemId, it.ItemNum); });
          evaluateTasks(st);
          store.save();
          recvFrames = hudDiffFrames(st, hudBefore);
          const newApps = (st.apprentices || []).filter(function (a) {
            return a && !oldAppIds.has(Number(a.id) || 0);
          });
          if (newApps.length) recvFrames.push(autoApprenticeUpdateFrame(st, newApps));
        });
        if (ctx && typeof ctx.pushToRole === "function" && recvFrames.length) {
          ctx.pushToRole(rid, recvFrames);
        }
      }
    });
    ws.history.push({ action: "sendReward", cfgId: cfgId, roleIds: ids, ts: Date.now() });
    if (ws.history.length > 100) ws.history = ws.history.slice(-100);
    world.save();
    return [{ name: "SCSlgThroneKingSendKingReward", obj: {} }];
  },

  CSSlgThroneKingQueryHistroyList: function (ctx, body) {
    const ws = world.data().throne;
    const version = Date.now();
    const list = [];
    const totals = serverTotals();
    [1, 2].forEach(function (sid) {
      const info = totals.byServer[sid] || {};
      if (info.topRole) {
        list.push({
          KingRoleInfo: roleSimpleStruct(info.topRole.state, false),
          KingGuildInfo: info.topGuild ? guildEntrySimple(info.topGuild, sid) : null,
          StartTimeSec: version - 86400,
          EndTimeSec: version,
          Vwid: sid,
          ServerId: sid
        });
      }
    });
    return [{ name: "SCSlgThroneKingQueryHistroyList", obj: { HistroyInfo: list } }];
  },

  CSSlgThroneKingQueryOfficerHistoryList: function (ctx, body) {
    const ws = world.data().throne;
    const officeId = Number(body && body.OfficeId) || 0;
    const list = [];
    (ws.history || []).slice().reverse().forEach(function (h) {
      if (officeId > 0 && Number(h.officeId) !== officeId) return;
      const entry = realRoleById(Number(h.roleId));
      if (entry) list.push(roleCardFromEntry(entry, h.officeId, h.ts, h.ts + 3600 * 1000));
    });
    return [{ name: "SCSlgThroneKingQueryOfficerHistoryList", obj: { InfoList: list.slice(0, 50), OfficeId: officeId } }];
  },

  CSSlgThroneKingQueryKingSendRewardHistory: function (ctx, body) {
    const ws = world.data().throne;
    const list = (ws.history || []).filter(function (h) { return h.action === "sendReward"; }).slice(-20).map(function (h) {
      return {
        SendTimeMs: Number(h.ts) || Date.now(),
        RewardCfgId: Number(h.cfgId) || 0,
        RoleIdList: h.roleIds || []
      };
    });
    return [{ name: "SCSlgThroneKingQueryKingSendRewardHistory", obj: { HistoryList: list } }];
  },

  // ---- 跨服王座战况 / 榜单 / 奖励 ----
  CSCrossThroneMatchInfoReq: function (ctx, body) {
    return [{ name: "SCCrossThroneMatchInfoResp", obj: throneCrossMatchObj() }];
  },

  CSCrossThroneServerUnitInfo: function (ctx, body) {
    const list = Array.isArray(body && body.serverList) ? body.serverList.map(Number) : [1, 2];
    const map = {};
    list.forEach(function (sid) { map[String(sid)] = throneServerUnitObj(sid); });
    return [{ name: "SCCrossThroneServerUnitInfo", obj: { TournamentServerInfo: map } }];
  },

  CSCrossThroneScoreDetailReq: function (ctx, body) {
    const pageNum = Math.max(1, Number(body && body.PageNum) || 1);
    const pageSize = Math.max(1, Math.min(50, Number(body && body.PageSize) || 10));
    const totals = serverTotals();
    const left = totals.byServer[1];
    const right = totals.byServer[2];
    const leftInfo = { ServerId: 1, ServerChampionCount: left.championCount, Score: left.totalScore };
    const rightInfo = { ServerId: 2, ServerChampionCount: right.championCount, Score: right.totalScore };
    const records = [];
    const n = Math.min(10, Math.max(left.roles.length, right.roles.length));
    for (let i = 0; i < n; i++) {
      const lr = left.roles[i] || null;
      const rr = right.roles[i] || null;
      if (!lr && !rr) continue;
      const lScore = lr ? lr.combat : 0;
      const rScore = rr ? rr.combat : 0;
      records.push({
        Type: 1,
        Time: Math.floor(Date.now() / 1000) - i * 60,
        Score: Math.abs(lScore - rScore),
        WinDir: lScore >= rScore ? 1 : 2,
        RoleInfo: lr ? roleSimpleStruct(lr.state, false) : (rr ? roleSimpleStruct(rr.state, false) : couplePlaceholderSimple(0, "", 0)),
        LeftUnitInfo: leftInfo,
        RightUnitInfo: rightInfo,
        LeftGuildInfo: left.topGuild ? guildEntrySimple(left.topGuild, 1) : null,
        RightGuildInfo: right.topGuild ? guildEntrySimple(right.topGuild, 2) : null
      });
    }
    const start = (pageNum - 1) * pageSize;
    return [{
      name: "SCCrossThroneScoreDetailResp",
      obj: {
        LeftInfo: leftInfo,
        RightInfo: rightInfo,
        List: records.slice(start, start + pageSize),
        TotalCount: records.length
      }
    }];
  },

  CSCrossThroneWeekBattleReq: function (ctx, body) {
    const totals = serverTotals();
    const mk = function (sid) {
      const info = totals.byServer[sid] || {};
      return {
        ServerId: sid,
        ChampionCount: info.championCount || 0,
        Score: Number(info.totalScore) || 0,
        BestGuildId: info.topGuild ? info.topGuild.guildId : 0,
        BestGuildScore: info.topGuild ? Number(info.topGuild.combat) : 0,
        BestGuildName: info.topGuild ? info.topGuild.name : "",
        BestRoleInfo: info.topRole ? roleSimpleStruct(info.topRole.state, false) : couplePlaceholderSimple(0, "", 0),
        BestRoleScore: info.topRole ? Number(info.topRole.combat) : 0,
        PropertyList: []
      };
    };
    const r = throneNowRange();
    return [{
      name: "SCCrossThroneWeekBattleResp",
      obj: {
        BattleEndTime: r.endSec,
        HasPermissServerId: crossThroneWinServerId(),
        LeftInfo: mk(1),
        RightInfo: mk(2)
      }
    }];
  },

  CSCrossThroneWeekBattleRankReq: function (ctx, body) {
    const s = store.get();
    const totals = serverTotals();
    const personal = totals.roles.slice().sort(function (a, b) { return b.combat - a.combat; }).slice(0, 100);
    const personalList = personal.map(function (r) { return roleSimpleStruct(r.state, false); });
    const selfIdx = personal.findIndex(function (r) { return r.roleId === Number(s.player.roleId); });
    const guildList = totals.guilds.slice(0, 50).map(function (g) {
      return {
        GuildId: g.guildId,
        GuildName: g.name,
        GuildFlag: g.flagId,
        GuildFlagColor: g.flagColor,
        Score: g.combat,
        Rank: g.rank,
        ServerId: g.serverId,
        Level: g.level,
        Combat: g.combat
      };
    });
    const myGuild = s.guild ? guildList.find(function (g) { return Number(g.GuildId) === Number(s.guild.id); }) : null;
    return [{
      name: "SCCrossThroneWeekBattleRankResp",
      obj: {
        PersonalRankList: personalList,
        PersonalSelfRank: selfIdx >= 0 ? personalList[selfIdx] : null,
        GuildRankList: guildList,
        GuildSelfRank: myGuild || null
      }
    }];
  },

  CSSlgCrossThroneQueryBattleSummaryInfo: function (ctx, body) {
    const s = store.get();
    const vwid = Number(body && body.Vwid) || Number(s.player.serverId) || 1;
    const totals = serverTotals();
    const defSid = vwid === 2 ? 2 : 1;
    const invSid = defSid === 1 ? 2 : 1;
    const defInfo = totals.byServer[defSid] || {};
    const invInfo = totals.byServer[invSid] || {};
    const defUnit = throneServerUnitObj(defSid);
    const invUnit = throneServerUnitObj(invSid);
    const r = throneNowRange();
    const ws = world.data().throne;
    const taked = ws.scoreRewardTaken[String(s.player.roleId)] || [];
    const myScore = playerCombatScore(s);
    const rank = crossThroneRankEntries().find(function (x) { return x.entry.roleId === Number(s.player.roleId); });
    return [{
      name: "SCSlgCrossThroneQueryBattleSummaryInfo",
      obj: {
        ThroneStatusInfo: throneStatusObj(s.player.serverId, vwid),
        RoundInfo: {
          MatchId: "1001-" + vwid + "-1",
          WinnerServerId: (defInfo.totalScore >= invInfo.totalScore) ? defSid : invSid,
          LeftServerId: defSid,
          RightServerId: invSid,
          InvadeServerId: invSid,
          LeftTotalScore: Number(defInfo.totalScore) || 0,
          RightTotalScore: Number(invInfo.totalScore) || 0
        },
        DefenderServerUnitInfo: defUnit,
        InvadeServerUnitInfo: invUnit,
        MvpRoleInfo: defInfo.topRole ? roleSimpleStruct(defInfo.topRole.state, false) : couplePlaceholderSimple(0, "", 0),
        RoundEndSec: r.endSec,
        MvpScore: invInfo.topRole ? invInfo.topRole.combat : 0,
        CrossThroneScoreRewardTakeList: taked.map(Number),
        SelfNowScore: myScore,
        SelfServerWinTakeFlag: ws.serverWinTaken[String(s.player.roleId)] ? 1 : 0
      }
    }];
  },

  CSSlgCrossThroneScoreRankListReq: function (ctx, body) {
    const s = store.get();
    const ranked = crossThroneRankEntries();
    const selfIdx = ranked.findIndex(function (r) { return r.entry.roleId === Number(s.player.roleId); });
    const selfRank = selfIdx >= 0 ? {
      Score: ranked[selfIdx].Score,
      Rank: ranked[selfIdx].Rank,
      RoleSimple: ranked[selfIdx].RoleSimple
    } : {
      Score: playerCombatScore(s),
      Rank: ranked.length + 1,
      RoleSimple: roleSimpleStruct(s, true)
    };
    return [{
      name: "SCSlgCrossThroneScoreRankListResp",
      obj: {
        RankList: ranked.slice(0, 100).map(function (r) { return { Score: r.Score, Rank: r.Rank, RoleSimple: r.RoleSimple }; }),
        SelfRank: selfRank
      }
    }];
  },

  CSSlgThroneScoreRankListReq: function (ctx, body) {
    const s = store.get();
    const sid = Number(s.player.serverId) || 1;
    const ranked = crossThroneRankEntries().filter(function (r) { return r.entry.serverId === sid; });
    const selfIdx = ranked.findIndex(function (r) { return r.entry.roleId === Number(s.player.roleId); });
    const selfRank = selfIdx >= 0 ? { Score: ranked[selfIdx].Score, Rank: selfIdx + 1, RoleSimple: ranked[selfIdx].RoleSimple }
      : { Score: playerCombatScore(s), Rank: ranked.length + 1, RoleSimple: roleSimpleStruct(s, true) };
    return [{
      name: "SCSlgThroneScoreRankListResp",
      obj: {
        RankList: ranked.slice(0, 100).map(function (r, i) { return { Score: r.Score, Rank: i + 1, RoleSimple: r.RoleSimple }; }),
        SelfRank: selfRank
      }
    }];
  },

  CSSlgCrossThroneRoleScoreRewardTake: function (ctx, body) {
    const s = store.get();
    const ws = world.data().throne;
    const cfgId = Number(body && body.RewardCfgId) || 0;
    const rid = String(s.player.roleId);
    if (!Array.isArray(ws.scoreRewardTaken[rid])) ws.scoreRewardTaken[rid] = [];
    const items = [];
    const rows = crossThroneScoreRewardRows();
    const row = rows.find(function (r) { return Number(r.id) === cfgId; });
    const rank = crossThroneRankEntries().findIndex(function (x) { return x.entry.roleId === Number(s.player.roleId); }) + 1;
    if (row && ws.scoreRewardTaken[rid].indexOf(cfgId) < 0) {
      const range = Array.isArray(row.rank) ? row.rank.map(Number) : [1, 1];
      if (rank >= range[0] && rank <= range[1]) {
        addRewardPairs(s, row.reward || [], items);
        ws.scoreRewardTaken[rid].push(cfgId);
        world.save();
        store.save();
      }
    }
    const out = [{
      name: "SCSlgCrossThroneRoleScoreRewardTake",
      obj: { TakedCfgIdList: ws.scoreRewardTaken[rid].map(Number), Items: items }
    }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSSlgThroneRoleScoreRewardTake: function (ctx, body) {
    return explicit.CSSlgCrossThroneRoleScoreRewardTake(ctx, body).map(function (f) {
      if (f.name === "SCSlgCrossThroneRoleScoreRewardTake") {
        return { name: "SCSlgThroneRoleScoreRewardTake", obj: f.obj };
      }
      return f;
    });
  },

  CSSlgCrossThroneTakeServerWinReward: function (ctx, body) {
    const s = store.get();
    const ws = world.data().throne;
    const rid = String(s.player.roleId);
    const items = [];
    if (!ws.serverWinTaken[rid]) {
      const sid = Number(s.player.serverId) || 1;
      if (crossThroneWinServerId() === sid) {
        const act = crossThroneActivityRow(ws.actId || 1001);
        if (act) {
          addRewardPairs(s, act.sever_reward || [], items);
          ws.serverWinTaken[rid] = sid;
          world.save();
          store.save();
        }
      }
    }
    const out = [{ name: "SCSlgCrossThroneTakeServerWinReward", obj: { Items: items } }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  // ---- GVG 任务 / 挖掘 ----
  CSGvgTaskList: function (ctx, body) {
    const s = store.get();
    const module = Number(body && body.GvgTaskModule) || 0;
    const data = gvgTaskBeans(s, module);
    world.save();
    store.save();
    const now = Date.now();
    return [{
      name: "SCGvgTaskList",
      obj: {
        TaskModule: module,
        Tasks: data.tasks,
        ScoreAwardTookIds: data.mod.scoreTook.map(Number),
        ActStartMS: now - 3600 * 1000,
        ActEndMs: now + 7 * 86400 * 1000,
        VipScoreAwardTookIds: data.mod.vipScoreTook.map(Number)
      }
    }];
  },

  CSGvgTaskTakeAward: function (ctx, body) {
    const s = store.get();
    const module = Number(body && body.TaskModule) || 0;
    const ids = (Array.isArray(body && body.TaskPersistIds) ? body.TaskPersistIds : []).map(Number);
    const data = gvgTaskBeans(s, module);
    const rewardRows = config.rawTable("gvg_task_tbgvgtaskreward") || [];
    const rewardList = [];
    data.tasks.forEach(function (t) {
      if (ids.indexOf(Number(t.PersistId)) < 0) return;
      if (Number(t.Status) === 2) return;
      const row = rewardRows.find(function (r) { return Number(r.task_id) === Number(t.TaskId); });
      if (row) addRewardPairs(s, row.reward || [], rewardList);
      else {
        const trow = config.taskRow(t.TaskId);
        if (trow) addRewardPairs(s, trow.reward || [], rewardList);
      }
      addItem(s, gvgScoreItemId(), 10);
      data.mod.status[String(t.TaskId)] = 2;
      t.Status = 2;
      t.TaskVal = 1;
    });
    world.save();
    store.save();
    const out = [{
      name: "SCGvgTaskTakeAward",
      obj: { TaskModule: module, Tasks: data.tasks, RewardList: rewardList }
    }];
    if (rewardList.length) out.push(itemListPush(s));
    return out;
  },

  CSGvgTaskTakeScoreAward: function (ctx, body) {
    const s = store.get();
    const module = Number(body && body.TaskModule) || 0;
    const ids = (Array.isArray(body && body.SocreIds) ? body.SocreIds : []).map(Number);
    const isVip = Array.isArray(body && body.IsVip) ? body.IsVip : [];
    const mod = gvgTaskModuleState(s, module);
    const rows = gvgScoreRewardRows();
    const score = gvgScore(s);
    const rewardList = [];
    ids.forEach(function (sid, i) {
      const row = rows.find(function (r) { return Number(r.reward_id) === sid; });
      if (!row) return;
      if (score < (Number(row.count) || 0)) return;
      const vip = !!isVip[i];
      const tookList = vip ? mod.vipScoreTook : mod.scoreTook;
      if (tookList.indexOf(sid) >= 0) return;
      addRewardPairs(s, vip ? (row.vip_reward || row.reward || []) : (row.reward || []), rewardList);
      tookList.push(sid);
    });
    world.save();
    store.save();
    const out = [{
      name: "SCGvgTaskTakeScoreAward",
      obj: {
        TaskModule: module,
        ScoreAwardTookIds: mod.scoreTook.map(Number),
        RewardList: rewardList,
        VipScoreAwardTookIds: mod.vipScoreTook.map(Number)
      }
    }];
    if (rewardList.length) out.push(itemListPush(s));
    return out;
  },

  CSGetGvgTaskScoreTaskRewardReq: function (ctx, body) {
    const s = store.get();
    const scoreId = Number(body && body.ScoreId) || 0;
    const mod = gvgTaskModuleState(s, 0);
    const rows = gvgScoreRewardRows();
    const row = rows.find(function (r) { return Number(r.reward_id) === scoreId; });
    const rewards = [];
    if (row && gvgScore(s) >= (Number(row.count) || 0) && mod.scoreTook.indexOf(scoreId) < 0) {
      addRewardPairs(s, row.reward || [], rewards);
      mod.scoreTook.push(scoreId);
      world.save();
      store.save();
    }
    const out = [{ name: "SCGetGvgTaskScoreTaskRewardResp", obj: { ScoreId: scoreId, Rewards: rewards } }];
    if (rewards.length) out.push(itemListPush(s));
    return out;
  },

  CSGvgQueryDigValidReq: function (ctx, body) {
    const s = store.get();
    const vwid = Number(body && body.Vwid) || Number((s.slg && s.slg.worldId) || 1);
    const state = digEnsureNodesForState(s, vwid, Date.now());
    if (state.changed) store.save();
    return [{
      name: "SCGvgQueryDigValidResp",
      obj: {
        Vwid: vwid,
        InfoList: state.bucket.map(function (n) {
          return {
            NodeId: Number(n.nodeId) || 0,
            PosX: Number(n.x) || 0,
            PosY: Number(n.y) || 0,
            Status: Number(n.status) || 0,
            OwnerRoleId: Number(n.ownerRoleId) || 0
          };
        })
      }
    }];
  },

  CSGvgQueryDigRewardInfoReq: function (ctx, body) {
    const s = store.get();
    const vwid = Number(body && body.Vwid) || Number((s.slg && s.slg.worldId) || 1);
    const nodeId = Number(body && body.DigNodeId) || (vwid * 100 + 1);
    const state = digEnsureNodesForState(s, vwid, Date.now());
    const node = digFindWorldNodeInGvg(state.gvg, vwid, nodeId);
    if (!node) {
      return [{
        name: "SCGvgQueryDigRewardInfoResp",
        obj: {
          DigNodeId: nodeId,
          NodePosX: 0,
          NodePosY: 0,
          RewardItems: [],
          RewardPlayerInfos: [],
          CostTimeInfos: [],
          AllRewardRateList: [],
          OwnerInfo: roleSimpleStruct(s, true),
          IsExist: false,
          RandRewardDict: {},
          TotalRewardCount: 0
        }
      }];
    }
    const cfg = digConfigById(node.cfgId) || digConfigForNode(vwid, nodeId, Math.max(0, (Number(nodeId) % 100) - 1));
    const rewardItems = config.pairsToItems(digRewardPairsFor(cfg));
    const key = digNodeKey(vwid, nodeId);
    const dig = state.dig;
    const existing = dig.nodes[key] || {};
    const x = Number(node.x) || 0;
    const y = Number(node.y) || 0;
    const cfgId = cfg ? Number(cfg.id) : 0;
    if (Number(existing.cfgId) !== cfgId || Number(existing.x) !== x || Number(existing.y) !== y) {
      dig.nodes[key] = Object.assign({}, existing, {
        vwid: Number(vwid) || 1,
        nodeId: Number(nodeId) || 0,
        cfgId: cfgId,
        x: x,
        y: y,
        status: Number(node.status) || 0,
        ownerRoleId: Number(node.ownerRoleId) || 0,
        seededAt: Number(existing.seededAt) || Number(node.seededAt) || Date.now()
      });
      store.save();
    } else if (state.changed) {
      store.save();
    }
    const rate = rewardItems.length ? 100 : 0;
    return [{
      name: "SCGvgQueryDigRewardInfoResp",
      obj: {
        DigNodeId: nodeId,
        NodePosX: x,
        NodePosY: y,
        RewardItems: rewardItems,
        RewardPlayerInfos: [],
        CostTimeInfos: [],
        AllRewardRateList: rewardItems.length ? [rate] : [],
        OwnerInfo: roleSimpleStruct(s, true),
        IsExist: true,
        RandRewardDict: {},
        TotalRewardCount: rewardItems.length
      }
    }];
  },

  CSGvgDigGainRewardReq: function (ctx, body) {
    const s = store.get();
    const vwid = Number(body && body.Vwid) || Number((s.slg && s.slg.worldId) || 1);
    const nodeId = Number(body && body.DigNodeId) || (vwid * 100 + 1);
    const state = digEnsureNodesForState(s, vwid, Date.now());
    const gvg = state.gvg;
    const dig = state.dig;
    const rid = String(s.player.roleId);
    if (!gvg.digs[rid] || typeof gvg.digs[rid] !== "object") gvg.digs[rid] = { rewarded: [] };
    if (!Array.isArray(gvg.digs[rid].rewarded)) gvg.digs[rid].rewarded = [];
    const key = digNodeKey(vwid, nodeId);
    const node = digFindWorldNodeInGvg(gvg, vwid, nodeId);
    const items = [];
    let result = 2;
    let rewardRate = 0;
    if (node) {
      const already = !!dig.claimed[key] || gvg.digs[rid].rewarded.indexOf(key) >= 0;
      if (already) {
        result = 1;
      } else {
        const cfg = digConfigById(node.cfgId) || digConfigForNode(vwid, nodeId, Math.max(0, (Number(nodeId) % 100) - 1));
        const rewardItems = config.pairsToItems(digRewardPairsFor(cfg));
        rewardItems.forEach(function (it) {
          addItem(s, it.ItemId, it.ItemNum);
          items.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
        });
        if (items.length) {
          const now = Date.now();
          dig.claimed[key] = {
            vwid: Number(vwid) || 1,
            nodeId: Number(nodeId) || 0,
            cfgId: cfg ? Number(cfg.id) : 0,
            claimedAt: now,
            rewardItems: items.map(function (it) { return { ItemId: it.ItemId, ItemNum: it.ItemNum }; })
          };
          gvg.digs[rid].rewarded.push(key);
          node.status = 1;
          node.ownerRoleId = Number(s.player.roleId) || 0;
          if (dig.nodes[key]) {
            dig.nodes[key].status = 1;
            dig.nodes[key].ownerRoleId = node.ownerRoleId;
          }
          result = 0;
          rewardRate = 100;
          world.save();
          store.save();
        } else {
          result = 2;
        }
      }
    }
    if (result !== 0 && state.changed) store.save();
    const out = [{
      name: "SCGvgDigGainRewardResp",
      obj: { Result: result, RewardItems: items, RewardRate: rewardRate }
    }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  // ---- 世界地图联盟集结（Rally） ----
  CSQueryGuildRallyInfosReq: function (ctx, body) {
    const s = store.get();
    const ws = world.data();
    const gid = s.guild ? Number(s.guild.id) || 0 : 0;
    const rid = Number(s.player.roleId);
    const list = Object.keys(ws.rallies || {}).map(function (k) { return ws.rallies[k]; }).filter(function (r) {
      if (!r) return false;
      if (gid > 0 && Number(r.leaderGuildId) === gid) return true;
      return Number(r.leaderRoleId) === rid;
    });
    return [{ name: "SCQueryGuildRallyInfosResp", obj: { RallySimpleInfos: list.map(rallySimpleObj) } }];
  },

  CSQueryGuildRallyDetailReq: function (ctx, body) {
    const s = store.get();
    const armyId = Number(body && body.ArmyId) || 0;
    const rec = world.data().rallies[String(armyId)];
    return [{
      name: "SCQueryGuildRallyDetailResp",
      obj: { RallyInfo: rec ? rallyDetailObj(rec, Date.now()) : { BelongGuild: 0, ArmyInfos: [], RallyTargetInfo: null, PlayerInfos: [], HappenVwid: 0 } }
    }];
  },

  CSBatchQueryGuildRallyDetailReq: function (ctx, body) {
    const ids = (Array.isArray(body && body.ArmyIds) ? body.ArmyIds : []).map(Number);
    const now = Date.now();
    const ws = world.data();
    const infos = ids.map(function (id) {
      const rec = ws.rallies[String(id)];
      return rec ? rallyDetailObj(rec, now) : null;
    }).filter(Boolean);
    return [{
      name: "SCBatchQueryGuildRallyDetailResp",
      obj: { RallyInfos: infos, StartIdx: Number(body && body.StartIdx) || 0 }
    }];
  },

  CSSlgJoinRallyInfoReq: function (ctx, body) {
    const s = store.get();
    const ws = world.data();
    const gid = s.guild ? Number(s.guild.id) || 0 : 0;
    const byType = {};
    Object.keys(ws.rallies || {}).forEach(function (k) {
      const rec = ws.rallies[k];
      if (!rec) return;
      if (gid > 0 && Number(rec.leaderGuildId) !== gid) return;
      const t = Number(rec.rallyTypeId) || 1;
      byType[t] = (byType[t] || 0) + (Array.isArray(rec.joined) ? rec.joined.length : 0);
    });
    return [{ name: "SCSlgJoinRallyInfoNtf", obj: { MonsterType2JoinInfos: byType, MonsterType2HeadJoinInfos: {} } }];
  },

  CSMapNewRallySearch: function (ctx, body) {
    const s = store.get();
    const slg = s.slg || {};
    const ws = world.data();
    const cx = Number(slg.x) || 15;
    const cy = Number(slg.y) || 15;
    const list = Object.keys(ws.rallies || {}).map(function (k) { return ws.rallies[k]; }).filter(function (r) {
      if (!r) return false;
      const joined = Array.isArray(r.joined) ? r.joined.length : 0;
      return joined < (Number(r.maxTeamCount) || 5);
    });
    list.sort(function (a, b) {
      const da = Math.abs((Number(a.targetX) || 0) - cx) + Math.abs((Number(a.targetY) || 0) - cy);
      const db = Math.abs((Number(b.targetX) || 0) - cx) + Math.abs((Number(b.targetY) || 0) - cy);
      return da - db;
    });
    const best = list[0];
    return [{
      name: "SCMapNewRallySearch",
      obj: best ? { X: Number(best.targetX) || 0, Y: Number(best.targetY) || 0, NodeId: Number(best.armyId) || 0 }
        : { X: 0, Y: 0, NodeId: 0 }
    }];
  },

  CSSlgRallyHelpSpeedUpReq: function (ctx, body) {
    const s = store.get();
    const leaderId = Number(body && body.LeaderArmyId) || 0;
    const speedId = Number(body && body.SpeedUpArmyId) || 0;
    const vwid = Number(body && body.Vwid) || Number((s.slg && s.slg.worldId) || 1);
    const bft = Number(body && body.BattleFieldType) || 0;
    const ws = world.data();
    const rec = ws.rallies[String(leaderId)];
    const now = Date.now();
    let progress = null;
    if (rec) {
      const joined = Array.isArray(rec.joined) ? rec.joined : [];
      const member = joined.find(function (m) { return Number(m.armyId) === speedId; }) || joined[0];
      if (member) {
        member.arriveAt = Math.max(now, (Number(member.arriveAt) || now) - 3 * 60 * 1000);
        rec.arriveAt = member.arriveAt;
        progress = mapArmyProgressFromRally(rec, member, now);
        world.save();
        if (ctx && typeof ctx.pushToRole === "function") {
          ctx.pushToRole(Number(rec.leaderRoleId), [{
            name: "SCQueryGuildRallyInfoChangeNtf",
            obj: { RallySimpleInfo: rallySimpleObj(rec), IsDelete: false, IsAdd: false }
          }]);
        }
      }
    }
    return [{
      name: "SCSlgRallyHelpSpeedUpResp",
      obj: {
        LeaderArmyId: leaderId,
        SpeedUpArmyId: speedId,
        SpeedChangedArmyInfo: progress,
        Vwid: vwid,
        BattleFieldType: bft
      }
    }];
  },

  CSSlgRallyForceCancelReq: function (ctx, body) {
    const s = store.get();
    const cancelId = Number(body && body.CancelArmyId) || 0;
    const bft = Number(body && body.BattleFieldType) || 0;
    const ws = world.data();
    const rec = ws.rallies[String(cancelId)];
    if (rec) {
      const leaderId = Number(rec.leaderRoleId) || 0;
      if (leaderId === Number(s.player.roleId) || leaderId === 0) {
        delete ws.rallies[String(cancelId)];
        pushGuildFrame(ctx, s, [{
          name: "SCGuildRallyCancelToastNtf",
          obj: { CancelReason: 1, LeaderRoleId: leaderId, LeaderRoleName: rec.leaderName || "", Vwid: Number(rec.vwid) || 1 }
        }]);
      } else if (Array.isArray(rec.joined)) {
        rec.joined = rec.joined.filter(function (m) { return Number(m.roleId) !== Number(s.player.roleId) && Number(m.armyId) !== cancelId; });
      }
      world.save();
    }
    return [{ name: "SCSlgRallyForceCancelResp", obj: { CancelArmyId: cancelId, BattleFieldType: bft } }];
  },

  CSSlgRallyForceKickReq: function (ctx, body) {
    const leaderId = Number(body && body.LeaderArmyId) || 0;
    const kickId = Number(body && body.KickArmyId) || 0;
    const ws = world.data();
    const rec = ws.rallies[String(leaderId)];
    if (rec && Array.isArray(rec.joined)) {
      const removed = rec.joined.find(function (m) { return Number(m.armyId) === kickId; });
      rec.joined = rec.joined.filter(function (m) { return Number(m.armyId) !== kickId; });
      world.save();
      if (removed && ctx && typeof ctx.pushToRole === "function") {
        ctx.pushToRole(Number(removed.roleId), [{
          name: "SCQueryGuildRallyInfoChangeNtf",
          obj: { RallySimpleInfo: rallySimpleObj(rec), IsDelete: false, IsAdd: false }
        }]);
      }
    }
    return [{ name: "SCSlgRallyForceKickResp", obj: { BattleFieldType: Number(body && body.BattleFieldType) || 0 } }];
  },

  CSSlgRallyFavoriteRoleReq: function (ctx, body) {
    const s = store.get();
    const ws = world.data();
    const rid = String(s.player.roleId);
    const target = Number(body && body.TargetRoleId) || 0;
    const fav = !!body.IsFavorite;
    if (!Array.isArray(ws.favorites[rid])) ws.favorites[rid] = [];
    if (target > 0) {
      const idx = ws.favorites[rid].indexOf(target);
      if (fav && idx < 0) ws.favorites[rid].push(target);
      if (!fav && idx >= 0) ws.favorites[rid].splice(idx, 1);
      world.save();
    }
    return [{ name: "SCSlgRallyFavoriteRoleResp", obj: { TargetRoleId: target, IsFavorite: fav } }];
  },

  CSQuerySlgRallyFavoriteRolesReq: function (ctx, body) {
    const s = store.get();
    const list = world.data().favorites[String(s.player.roleId)] || [];
    return [{ name: "SCQuerySlgRallyFavoriteRolesResp", obj: { TargetRoleIds: list.map(Number) } }];
  },

  CSGetDailyRallyExtraRewardReq: function (ctx, body) {
    const s = store.get();
    const activityId = Number(body && body.ActivityId) || 0;
    if (!s.world || typeof s.world !== "object") s.world = {};
    if (!s.world.rallyDaily || typeof s.world.rallyDaily !== "object") s.world.rallyDaily = {};
    const day = todayKey(Date.now());
    const items = [];
    if (activityId > 0 && s.world.rallyDaily[String(activityId)] !== day) {
      const row = activityRowById(activityId);
      let pairs = [];
      if (row && Array.isArray(row.parameter) && row.parameter.length) pairs = row.parameter;
      if (!pairs.length) pairs = [[2, 100]];
      addRewardPairs(s, pairs, items);
      s.world.rallyDaily[String(activityId)] = day;
      store.save();
      world.save();
    }
    const out = [{ name: "SCGetDailyRallyExtraRewardResp", obj: { ActivityId: activityId, Items: items } }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSQueryOfflineRallySettingReq: function (ctx, body) {
    const s = store.get();
    const cfg = (s.world && s.world.offlineRallySetting) || {};
    return [{
      name: "SCQueryOfflineRallySettingResp",
      obj: {
        DisableAutoJoinNormalRallyNpc: !!cfg.disableNormal,
        DisableAutoJoinSpecialRallyNpc: !!cfg.disableSpecial,
        AllowAutoRallyWhenHospitalLow: !!cfg.allowLowHospital,
        DisableAutoJoinFrostSuanniRallyNpc: !!cfg.disableFrost
      }
    }];
  },

  // ---- 仙门互助 / 增援（建筑求助、减少时间） ----
  CSGuildAddMutualAidBuildingReq: function (ctx, body) {
    const s = store.get();
    const bid = Number(body && body.BuidlingId) || Number(body && body.BuildingId) || 0;
    const ws = world.data();
    if (bid > 0) {
      const key = String(s.player.roleId) + ":" + bid;
      const b = (s.buildings || []).find(function (x) { return Number(x.id) === bid; }) || {};
      const entry = {
        RoleID: Number(s.player.roleId),
        AidType: 0,
        BuildingId: bid,
        Level: Number(b.level) || 1,
        CreateTime: Date.now(),
        HelpCount: 0,
        MaxCount: 10,
        roleName: s.player.name || ""
      };
      ws.help.buildings[key] = entry;
      world.saveNow();
      pushGuildFrame(ctx, s, [{
        name: "SCNotifyGuildMutualAidBuildingList",
        obj: {
          Infos: Object.keys(ws.help.buildings).map(function (k) {
            const e = ws.help.buildings[k];
            return { RoleID: e.RoleID, BuildingId: e.BuildingId, Level: e.Level, CreateTime: e.CreateTime, HelpCount: e.HelpCount, MaxCount: e.MaxCount };
          })
        }
      }]);
    }
    return [{ name: "SCGuildAddMutualAidBuildingResp", obj: {} }];
  },

  CSGuildGetMutualAidBuildingListReq: function (ctx, body) {
    const s = store.get();
    const ws = world.data();
    const daily = helpDailyState(s);
    const infos = Object.keys(ws.help.buildings).map(function (k) {
      const e = ws.help.buildings[k];
      return { RoleID: e.RoleID, BuildingId: e.BuildingId, Level: e.Level, CreateTime: e.CreateTime, HelpCount: e.HelpCount, MaxCount: e.MaxCount };
    });
    return [
      { name: "SCGuildGetMutualAidBuildingListResp", obj: { TodayRewardedCount: Number(daily.count) || 0 } },
      { name: "SCNotifyGuildMutualAidBuildingList", obj: { Infos: infos } }
    ];
  },

  CSGuildGetMutualAidListReq: function (ctx, body) {
    const s = store.get();
    const ws = world.data();
    const daily = helpDailyState(s);
    const infos = guildMutualAidQueue(ws);
    world.saveNow();
    store.save();
    return [
      { name: "SCGuildGetMutualAidListResp", obj: { TodayRewardedCount: Number(daily.count) || 0 } },
      { name: "SCNotifyGuildMutualAidList", obj: { Infos: infos } }
    ];
  },

  CSGuildAddMutualAidHealingReq: function (ctx, body) {
    const s = store.get();
    const ws = world.data();
    const now = Date.now();
    const selfId = Number(s.player.roleId) || 0;
    if (!ws.help.healing || typeof ws.help.healing !== "object") ws.help.healing = {};
    ws.help.healing[String(selfId)] = {
      RoleID: selfId,
      AidType: 1,
      CreateTime: now,
      HelpCount: 0,
      MaxCount: 10,
      BuildingId: 0,
      BuildingLevel: 0,
      GongFaCfgId: 0,
      GongFaLevel: 0,
      SpecialAidType: 0,
      roleName: s.player.name || ""
    };
    if (!s.hospital || typeof s.hospital !== "object") s.hospital = {};
    s.hospital.aidRequestAt = now;
    const daily = helpDailyState(s);
    const infos = guildMutualAidQueue(ws);
    world.saveNow();
    store.save();
    pushGuildFrame(ctx, s, [{ name: "SCNotifyGuildMutualAidList", obj: { Infos: infos } }]);
    return [
      { name: "SCGuildAddMutualAidHealingResp", obj: {} },
      { name: "SCNotifyGuildMutualAidList", obj: { Infos: infos } },
      { name: "SCGuildGetMutualAidListResp", obj: { TodayRewardedCount: Number(daily.count) || 0 } }
    ];
  },

  CSGuildHelpPublishReq: function (ctx, body) {
    const s = store.get();
    const ws = world.data();
    const now = Date.now();
    const daily = helpDailyState(s);
    const selfId = Number(s.player.roleId) || 0;
    let aidType = 0;
    let bid = 0;
    let gongFaCfgId = 0;
    let gongFaLevel = 0;
    const tech = s.technology && s.technology.nodes ? s.technology.nodes : {};
    Object.keys(tech).some(function (k) {
      const rec = tech[k];
      if (rec && Number(rec.status) === 2 && Number(rec.endTime) > now) {
        gongFaCfgId = Number(k) || 0;
        gongFaLevel = Number(rec.level) || 1;
        aidType = 3;
        return true;
      }
      return false;
    });
    if (!gongFaCfgId) {
      (s.buildings || []).some(function (b) {
        if (!bid && Number(b.upgradeEnd) > now) {
          bid = Number(b.id) || 0;
          return true;
        }
        return false;
      });
    }
    if (!gongFaCfgId && !bid) {
      (s.buildings || []).some(function (b) {
        if (!bid && Number(b.id) > 0) {
          bid = Number(b.id) || 0;
          return true;
        }
        return false;
      });
    }
    const key = gongFaCfgId ? ("gf:" + selfId + ":" + gongFaCfgId) : (String(selfId) + ":" + (bid || 1001));
    if (!ws.help.buildings[key]) {
      ws.help.buildings[key] = {
        RoleID: selfId,
        AidType: aidType,
        BuildingId: gongFaCfgId ? 0 : (bid || 1001),
        Level: gongFaCfgId ? 0 : (buildingLevel(s, bid || 1001) || 1),
        GongFaCfgId: gongFaCfgId,
        GongFaLevel: gongFaLevel,
        SpecialAidType: 0,
        CreateTime: now,
        HelpCount: 0,
        MaxCount: 10,
        roleName: s.player.name || ""
      };
    }
    s.guildHelpPublishedAt = now;
    const infos = guildMutualAidQueue(ws);
    const buildingInfos = Object.keys(ws.help.buildings).map(function (k) {
      const e = ws.help.buildings[k];
      return { RoleID: e.RoleID, BuildingId: e.BuildingId, Level: e.Level, CreateTime: e.CreateTime, HelpCount: e.HelpCount, MaxCount: e.MaxCount };
    });
    world.saveNow();
    store.save();
    pushGuildFrame(ctx, s, [{ name: "SCNotifyGuildMutualAidList", obj: { Infos: infos } }]);
    return [
      { name: "SCGuildGetMutualAidListResp", obj: { TodayRewardedCount: Number(daily.count) || 0 } },
      { name: "SCNotifyGuildMutualAidList", obj: { Infos: infos } },
      { name: "SCNotifyGuildMutualAidBuildingList", obj: { Infos: buildingInfos } }
    ];
  },

  CSGuildHelpOthersReq: function (ctx, body) {
    const s = store.get();
    const ws = world.data();
    const now = Date.now();
    const daily = helpDailyState(s);
    const selfId = Number(s.player.roleId) || 0;
    const items = [];
    let helpedCount = 0;
    const targetNotify = [];
    Object.keys(ws.help.buildings).forEach(function (k) {
      const e = ws.help.buildings[k];
      if (!e || Number(e.RoleID) === selfId) return;
      if (Number(e.HelpCount) >= Number(e.MaxCount)) return;
      e.HelpCount = (Number(e.HelpCount) || 0) + 1;
      helpedCount++;
      reduceAidTargetTime(e, now, ctx);
      targetNotify.push({
        RoleID: Number(e.RoleID) || 0,
        HelpedCount: Number(e.HelpCount) || 0,
        MaxCount: Number(e.MaxCount) || 0,
        ReduceTime: 300,
        RoleName: e.roleName || "",
        AidType: Number(e.AidType) || 0,
        BuildingId: Number(e.BuildingId) || 0,
        Level: Number(e.Level) || 0,
        GongFaCfgId: Number(e.GongFaCfgId) || 0,
        SpecialAidType: Number(e.SpecialAidType) || 0
      });
    });
    if (ws.help.healing && typeof ws.help.healing === "object") {
      Object.keys(ws.help.healing).forEach(function (k) {
        const e = ws.help.healing[k];
        if (!e || Number(e.RoleID) === selfId) return;
        if (Number(e.HelpCount) >= Number(e.MaxCount)) return;
        e.HelpCount = (Number(e.HelpCount) || 0) + 1;
        helpedCount++;
        reduceAidTargetTime(e, now, ctx);
        targetNotify.push({
          RoleID: Number(e.RoleID) || 0,
          HelpedCount: Number(e.HelpCount) || 0,
          MaxCount: Number(e.MaxCount) || 0,
          ReduceTime: 300,
          RoleName: e.roleName || "",
          AidType: 1,
          BuildingId: 0,
          Level: 0,
          GongFaCfgId: 0,
          SpecialAidType: Number(e.SpecialAidType) || 0
        });
      });
    }
    if (helpedCount > 0) {
      daily.count = (Number(daily.count) || 0) + helpedCount;
      for (let i = 0; i < helpedCount; i++) {
        guildHelpRewardList(s, daily, items);
        progressTrack.bump(s, "guildHelpCount", 1);
      }
      world.saveNow();
    }
    const changed = evaluateTasks(s);
    if (helpedCount > 0 || items.length) store.save();
    const infos = guildMutualAidQueue(ws);
    const out = [{
      name: "SCGuildHelpOtherReduceTimeResp",
      obj: { Count: helpedCount, Items: items, TodayRewardedCount: Number(daily.count) || 0 }
    }, { name: "SCNotifyGuildMutualAidList", obj: { Infos: infos } }];
    if (targetNotify.length) {
      pushGuildFrame(ctx, s, targetNotify.map(function (n) {
        return {
          name: "SCNotifyGuildMutualAidReduceTime",
          obj: {
            RoleID: n.RoleID,
            HelpedCount: n.HelpedCount,
            MaxCount: n.MaxCount,
            ReduceTime: n.ReduceTime,
            RoleName: n.RoleName,
            AidType: n.AidType,
            BuildingId: n.BuildingId,
            Level: n.Level,
            GongFaCfgId: n.GongFaCfgId,
            SpecialAidType: n.SpecialAidType
          }
        };
      }));
    }
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSGuildHelpProgressRewardReq: function (ctx, body) {
    const s = store.get();
    const ws = world.data();
    const daily = helpDailyState(s);
    const limit = guildHelpRewardConfig().limit;
    const tiers = [Math.max(1, Math.ceil(limit / 3)), Math.max(2, Math.ceil((limit * 2) / 3)), limit];
    if (!daily.progressClaimed || typeof daily.progressClaimed !== "object") daily.progressClaimed = {};
    const count = Number(daily.count) || 0;
    const items = [];
    let claimedTiers = 0;
    tiers.forEach(function (tier) {
      const key = String(tier);
      if (daily.progressClaimed[key]) return;
      if (count < tier) return;
      daily.progressClaimed[key] = true;
      claimedTiers++;
      guildHelpRewardConfig().items.forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        items.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
      });
    });
    if (claimedTiers > 0) {
      s.guildHelpProgressRewardAt = Date.now();
      world.saveNow();
      store.save();
    }
    const infos = guildMutualAidQueue(ws);
    const out = [{
      name: "SCGuildHelpOtherReduceTimeResp",
      obj: { Count: claimedTiers, Items: items, TodayRewardedCount: Number(daily.count) || 0 }
    }, { name: "SCNotifyGuildMutualAidList", obj: { Infos: infos } }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSGuildHelpOtherReduceTimeReq: function (ctx, body) {
    const s = store.get();
    const daily = helpDailyState(s);
    const ws = world.data();
    let helped = null;
    const now = Date.now();
    Object.keys(ws.help.buildings).some(function (k) {
      const e = ws.help.buildings[k];
      if (Number(e.RoleID) === Number(s.player.roleId)) return false;
      if (Number(e.HelpCount) >= Number(e.MaxCount)) return false;
      e.HelpCount = (Number(e.HelpCount) || 0) + 1;
      helped = e;
      reduceAidTargetTime(e, now, ctx);
      return true;
    });
    if (!helped && ws.help.healing && typeof ws.help.healing === "object") {
      Object.keys(ws.help.healing).some(function (k) {
        const e = ws.help.healing[k];
        if (!e || Number(e.RoleID) === Number(s.player.roleId)) return false;
        if (Number(e.HelpCount) >= Number(e.MaxCount)) return false;
        e.HelpCount = (Number(e.HelpCount) || 0) + 1;
        helped = e;
        reduceAidTargetTime(e, now, ctx);
        return true;
      });
    }
    const items = [];
    if (helped) {
      daily.count = (Number(daily.count) || 0) + 1;
      guildHelpRewardList(s, daily, items);
      progressTrack.bump(s, "guildHelpCount", 1);
      world.saveNow();
    }
    const changed = evaluateTasks(s);
    store.save();
    const out = [{
      name: "SCGuildHelpOtherReduceTimeResp",
      obj: { Count: helped ? 1 : 0, Items: items, TodayRewardedCount: Number(daily.count) || 0 }
    }];
    if (helped) {
      pushGuildFrame(ctx, s, [{
        name: "SCNotifyGuildMutualAidReduceTime",
        obj: {
          RoleID: Number(helped.RoleID) || 0,
          HelpedCount: Number(helped.HelpCount) || 0,
          MaxCount: Number(helped.MaxCount) || 0,
          ReduceTime: 300,
          RoleName: helped.roleName || "",
          AidType: Number(helped.AidType) || 0,
          BuildingId: Number(helped.BuildingId) || 0,
          Level: Number(helped.Level) || 0,
          GongFaCfgId: Number(helped.GongFaCfgId) || 0,
          SpecialAidType: Number(helped.SpecialAidType) || 0
        }
      }]);
    }
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSGongFaAddMutualAidBuildingReq: function (ctx, body) {
    const s = store.get();
    const tech = ensureTechnology(s);
    const now = Date.now();
    Object.keys(tech.nodes || {}).forEach(function (k) {
      const rec = tech.nodes[k];
      if (rec && Number(rec.status) === 2 && Number(rec.endTime) > now) {
        const cut = Math.min(Number(rec.endTime) - now, 5 * 60 * 1000);
        rec.endTime = Number(rec.endTime) - cut;
      }
    });
    store.save();
    return [{ name: "SCGongFaAddMutualAidBuildingResp", obj: {} }];
  },

  // ---- 角色城池驻防 / 增援 / 护盾 ----
  CSQueryRoleCityAssistInfoReq: function (ctx, body) {
    const s = store.get();
    const targetId = Number(body && body.RoleId) || Number(s.player.roleId);
    const list = world.data().assist[String(targetId)] || [];
    const now = Date.now();
    return [{
      name: "SCQueryRoleCityAssistInfoResp",
      obj: {
        AssistArmyInfos: list.map(function (a) {
          return {
            Id: Number(a.armyId) || 0,
            CityId: 0,
            OwnerId: Number(a.helperRoleId) || 0,
            StartTime: Number(a.startTime) || now,
            UpdateTime: now,
            RemainTime: Math.max(0, (Number(a.arriveAt) || now) - now),
            OriginalTotalTime: Number(a.totalTime) || 1000,
            Type: 1,
            WorkType: 11,
            StartX: Number(a.x) || 0,
            StartY: Number(a.y) || 0,
            EndX: Number(a.tx) || 0,
            EndY: Number(a.ty) || 0,
            Head: "",
            ParentArmyOwnerId: targetId,
            TargetNodeType: 1,
            EndTsMillis: Number(a.arriveAt) || now,
            Vwid: Number(a.vwid) || 1,
            CombatScore: Number(a.combat) || 1000,
            RoleName: a.helperName || ""
          };
        })
      }
    }];
  },

  CSSlgRoleCityAssistKickReq: function (ctx, body) {
    const s = store.get();
    const kickId = Number(body && body.KickArmyId) || 0;
    const ws = world.data();
    const key = String(s.player.roleId);
    if (Array.isArray(ws.assist[key])) {
      ws.assist[key] = ws.assist[key].filter(function (a) { return Number(a.armyId) !== kickId; });
      world.save();
    }
    return [{ name: "SCSlgRoleCityAssistKickResp", obj: {} }];
  },

  CSSlgUseRoleCityShieldReq: function (ctx, body) {
    const s = store.get();
    const itemId = Number(body && body.ShieldItemId) || 0;
    let used = false;
    if (itemId > 0 && consumeItems(s, itemId, 1)) used = true;
    if (used) {
      const slg = ensureSlg(s);
      const now = Date.now();
      slg.protectionEnd = Math.max(now, Number(slg.protectionEnd) || 0) + 8 * 3600 * 1000;
      if (!Array.isArray(slg.shieldChangeLogs)) slg.shieldChangeLogs = [];
      slg.shieldChangeLogs.push({
        GuildId: s.guild ? Number(s.guild.id) || 0 : 0,
        Ms: now,
        MapPoint1: { X: Number(slg.x) || 15, Y: Number(slg.y) || 15, Vwid: Number(slg.worldId) || 1 },
        R1: 8,
        MapPoint2: { X: Number(slg.homeX) || Number(slg.x) || 15, Y: Number(slg.homeY) || Number(slg.y) || 15, Vwid: Number(slg.worldId) || 1 },
        R2: 1
      });
      if (slg.shieldChangeLogs.length > 100) slg.shieldChangeLogs = slg.shieldChangeLogs.slice(-100);
      store.save();
    }
    return [{ name: "SCSlgUseRoleCityShieldResp", obj: {} }];
  },

  CSSlgQueryRoleCitySoldiersReq: function (ctx, body) {
    const s = store.get();
    const targetId = Number(body && body.RoleId) || Number(s.player.roleId);
    const entry = targetId === Number(s.player.roleId) ? { state: s } : realRoleById(targetId);
    const st = entry && entry.state ? entry.state : s;
    const total = ((st.apprentices || []).length * 100) + Math.round(playerCombatScore(st) / 10) + 500;
    return [{ name: "SCSlgQueryRoleCitySoldiersResp", obj: { Amount: total } }];
  },

  CSQueryRoleCityExtraInfoReq: function (ctx, body) {
    const s = store.get();
    const targetId = Number(body && body.RoleId) || Number(s.player.roleId);
    const entry = targetId === Number(s.player.roleId) ? { state: s } : realRoleById(targetId);
    const st = entry && entry.state ? entry.state : s;
    const couple = ensureCouple(st);
    return [{ name: "SCQueryRoleCityExtraInfoResp", obj: { CoupleRoleName: couple.partnerName || "" } }];
  },

  // ---- 赛季地图 / 道统 / S2 资源交换 / 赛季队伍 ----
  CSSeasonGroupInfoReq: function (ctx, body) {
    const totals = serverTotals();
    const groups = [1, 2].map(function (sid) {
      const info = totals.byServer[sid] || {};
      return {
        OrgServerId: sid,
        KingRoleInfo: info.topRole ? roleSimpleStruct(info.topRole.state, false) : couplePlaceholderSimple(0, "", 0)
      };
    });
    return [{ name: "SCSeasonGroupInfoResp", obj: { GroupInfos: groups } }];
  },

  CSSeasonDaoInfoReq: function (ctx, body) {
    const s = store.get();
    const totals = serverTotals();
    const nowSec = Math.floor(Date.now() / 1000);
    const daos = [1, 2, 3, 4].map(function (i) {
      const sid = i % 2 === 1 ? 1 : 2;
      const info = totals.byServer[sid] || {};
      return {
        DaoId: i,
        GuildInfo: info.topGuild ? guildEntrySimple(info.topGuild, sid) : null,
        DaozuInfo: info.topRole ? roleSimpleStruct(info.topRole.state, false) : couplePlaceholderSimple(0, "", 0)
      };
    });
    const myGuild = s.guild ? realGuildEntries().find(function (g) { return Number(g.guildId) === Number(s.guild.id); }) : null;
    return [{
      name: "SCSeasonDaoInfoResp",
      obj: {
        Info: {
          Phase: 1,
          SelectStartTimeSec: nowSec - 3600,
          AssignTimeSec: nowSec + 86400,
          Daos: daos,
          OriginGuildInfo: myGuild ? guildEntrySimple(myGuild, Number(s.player.serverId) || 1) : null,
          ShowSelectRedDot: false,
          ShowLawRedDot: false
        }
      }
    }];
  },

  CSSeasonDaoSelectInfoReq: function (ctx, body) {
    const s = store.get();
    const se = seasonState();
    const list = se.selectedDaos[String(s.player.roleId)] || [1, 2];
    return [{ name: "SCSeasonDaoSelectInfoResp", obj: { Rank: 1, DaoIds: list.map(Number) } }];
  },

  CSSeasonDaoSelectReq: function (ctx, body) {
    const s = store.get();
    const se = seasonState();
    const ids = (Array.isArray(body && body.DaoIds) ? body.DaoIds : []).map(Number).filter(function (n) { return n >= 1 && n <= 9; }).slice(0, 3);
    se.selectedDaos[String(s.player.roleId)] = ids;
    world.save();
    return [{ name: "SCSeasonDaoSelectResp", obj: { DaoIds: ids } }];
  },

  CSSeasonDaoHallInfoReq: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCSeasonDaoHallInfoResp", obj: { Info: seasonDaoHallObj(s) } }];
  },

  CSSeasonDaoHallSelectReq: function (ctx, body) {
    const s = store.get();
    const hall = seasonDaoHall(s);
    const daoId = Number(body && body.DaoId) || 1;
    if (hall.unlocked.indexOf(daoId) >= 0) {
      hall.daoId = daoId;
      world.save();
    }
    return [{ name: "SCSeasonDaoHallSelectResp", obj: { Info: seasonDaoHallObj(s) } }];
  },

  CSSeasonDaoHallDailyRewardReq: function (ctx, body) {
    const s = store.get();
    const hall = seasonDaoHall(s);
    const day = todayKey(Date.now());
    const rewardsMap = {};
    const items = [];
    if (hall.dailyDay !== day) {
      const rows = config.rawTable("season_tbseasonrewards") || [];
      const pairs = rows[0] && rows[0].reward ? rows[0].reward : [[2, 500]];
      const list = addRewardPairs(s, pairs, items);
      list.forEach(function (it) { rewardsMap[String(it.ItemId)] = it.ItemNum; });
      hall.dailyDay = day;
      hall.dailyClaimTimeSec = Math.floor(Date.now() / 1000);
      world.save();
      store.save();
    }
    const out = [{ name: "SCSeasonDaoHallDailyRewardResp", obj: { Info: seasonDaoHallObj(s), Rewards: rewardsMap } }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSSeasonDaoLawInfoReq: function (ctx, body) {
    const se = seasonState();
    const nowSec = Math.floor(Date.now() / 1000);
    const laws = [];
    [1, 2, 3].forEach(function (daoId) {
      let law = se.laws[String(daoId)];
      if (!law) {
        law = { startTimeSec: nowSec, endTimeSec: nowSec + 3600, cooldownEndTimeSec: 0 };
        se.laws[String(daoId)] = law;
      }
      laws.push(seasonLawObj(daoId, law));
    });
    world.save();
    return [{ name: "SCSeasonDaoLawInfoResp", obj: { Laws: laws } }];
  },

  CSSeasonDaoUseLawReq: function (ctx, body) {
    const s = store.get();
    const se = seasonState();
    const daoId = Number(body && body.DaoId) || 1;
    const nowSec = Math.floor(Date.now() / 1000);
    const law = { startTimeSec: nowSec, endTimeSec: nowSec + 3600, cooldownEndTimeSec: nowSec + 7200 };
    se.laws[String(daoId)] = law;
    se.history.push({
      daoId: daoId,
      startTimeSec: nowSec,
      endTimeSec: nowSec + 3600,
      roleId: Number(s.player.roleId),
      roleName: s.player.name || "",
      guildSimpleName: s.guild ? (s.guild.simpleName || String(s.guild.name || "").slice(0, 2)) : "",
      ts: nowSec
    });
    if (se.history.length > 100) se.history = se.history.slice(-100);
    world.save();
    return [{ name: "SCSeasonDaoUseLawResp", obj: { Law: seasonLawObj(daoId, law) } }];
  },

  CSSeasonDaoUseHistoryReq: function (ctx, body) {
    const se = seasonState();
    const list = (se.history || []).slice().reverse().map(function (h) {
      const entry = realRoleById(Number(h.roleId));
      return {
        Law: seasonLawObj(h.daoId, { startTimeSec: h.startTimeSec, endTimeSec: h.endTimeSec, cooldownEndTimeSec: 0 }),
        CasterInfo: entry ? roleSimpleStruct(entry.state, false) : couplePlaceholderSimple(h.roleId, h.roleName, 0),
        GuildSimpleName: h.guildSimpleName || "",
        SeasonDaoUseHistoryTimeSec: Number(h.ts) || 0
      };
    });
    return [{ name: "SCSeasonDaoUseHistoryResp", obj: { DaoUseHistory: list } }];
  },

  CSS2SeasonResExchangeQueryInfoReq: function (ctx, body) {
    const s = store.get();
    const se = seasonState();
    const rid = String(s.player.roleId);
    const records = se.exchange[rid] || [];
    const rows = s2ExchangeRows();
    const list = rows.map(function (row) {
      const rec = (Array.isArray(records) ? records : []).find(function (r) {
        return Number(r.sourceItemId) === Number(row.source_item_id) && Number(r.targetItemId) === Number(row.target_item_id);
      });
      return s2ExchangeStruct(row, rec || {});
    });
    const targetId = Number(body && body.TargetItemId) || 0;
    const picked = list.find(function (x) { return Number(x.TargetItemId) === targetId; }) || list[0] || {};
    return [{ name: "SCS2SeasonResExchangeInfoResp", obj: { Data: picked, DataList: list } }];
  },

  CSS2SeasonResExchangeStartReq: function (ctx, body) {
    const s = store.get();
    const se = seasonState();
    const rid = String(s.player.roleId);
    const count = Math.max(1, Number(body && body.Count) || 1);
    const sourceId = Number(body && body.SourceItemId) || 0;
    const targetId = Number(body && body.TargetItemId) || 0;
    const row = s2ExchangeRows().find(function (r) {
      return Number(r.source_item_id) === sourceId && Number(r.target_item_id) === targetId;
    });
    if (!Array.isArray(se.exchange[rid])) se.exchange[rid] = [];
    if (row && consumeItems(s, sourceId, count)) {
      se.exchange[rid] = se.exchange[rid].filter(function (r) {
        return !(Number(r.sourceItemId) === sourceId && Number(r.targetItemId) === targetId);
      });
      const now = Date.now();
      const rec = { sourceItemId: sourceId, targetItemId: targetId, count: count, recieveCount: 0, startMs: now, endMs: now };
      se.exchange[rid].push(rec);
      world.save();
      store.save();
    }
    const records = se.exchange[rid] || [];
    const list = s2ExchangeRows().map(function (r) {
      const rec = records.find(function (x) {
        return Number(x.sourceItemId) === Number(r.source_item_id) && Number(x.targetItemId) === Number(r.target_item_id);
      });
      return s2ExchangeStruct(r, rec || {});
    });
    const picked = list.find(function (x) { return Number(x.TargetItemId) === targetId; }) || list[0] || {};
    return [{ name: "SCS2SeasonResExchangeInfoResp", obj: { Data: picked, DataList: list } }];
  },

  CSS2SeasonResExchangeRewardReqV2: function (ctx, body) {
    const s = store.get();
    const se = seasonState();
    const rid = String(s.player.roleId);
    const sourceId = Number(body && body.SourceItemId) || 0;
    const targetId = Number(body && body.TargetItemId) || 0;
    const rows = s2ExchangeRows();
    const row = rows.find(function (r) {
      return Number(r.source_item_id) === sourceId && Number(r.target_item_id) === targetId;
    });
    const records = se.exchange[rid] || [];
    const rec = records.find(function (r) {
      return Number(r.sourceItemId) === sourceId && Number(r.targetItemId) === targetId;
    });
    const rewards = [];
    let totalCount = 0;
    if (row && rec) {
      const pending = Math.max(0, Number(rec.count) - Number(rec.recieveCount));
      if (pending > 0) {
        const ratio = Number(row.exchange_ratio) || 30;
        addItem(s, targetId, ratio * pending);
        rewards.push({ ItemId: targetId, ItemNum: ratio * pending });
        rec.recieveCount = Number(rec.count);
        totalCount = ratio * pending;
        world.save();
        store.save();
      }
      totalCount = Math.max(totalCount, Number(rec.count) || 0);
    }
    const out = [{ name: "SCS2SeasonResExchangeRewardResp", obj: { Rewards: rewards, TotalCount: totalCount } }];
    if (rewards.length) out.push(itemListPush(s));
    return out;
  },

  CSS2SeasonResExchangeCancelReq: function (ctx, body) {
    const s = store.get();
    const se = seasonState();
    const rid = String(s.player.roleId);
    const sourceId = Number(body && body.SourceItemId) || 0;
    const targetId = Number(body && body.TargetItemId) || 0;
    const records = se.exchange[rid] || [];
    const rec = records.find(function (r) {
      return Number(r.sourceItemId) === sourceId && Number(r.targetItemId) === targetId;
    });
    const rewards = [];
    let recieveCount = 0;
    if (rec) {
      const pending = Math.max(0, Number(rec.count) - Number(rec.recieveCount));
      if (pending > 0) {
        addItem(s, sourceId, pending);
        rewards.push({ ItemId: sourceId, ItemNum: pending });
      }
      recieveCount = Number(rec.recieveCount) || 0;
      se.exchange[rid] = records.filter(function (r) {
        return !(Number(r.sourceItemId) === sourceId && Number(r.targetItemId) === targetId);
      });
      world.save();
      store.save();
    }
    const out = [{
      name: "SCS2SeasonResExchangeCancelResp",
      obj: { Rewards: rewards, ResendItems: [], TotalCount: Number((rec && rec.count) || 0), RecieveCount: recieveCount }
    }];
    if (rewards.length) out.push(itemListPush(s));
    return out;
  },

  CSS2OccupyResAbandonReq: function (ctx, body) {
    return [{ name: "SCS2OccupyResAbandonResp", obj: {} }];
  },

  CSFinalSeasonPreActInfoReq: function (ctx, body) {
    const s = store.get();
    const nowSec = Math.floor(Date.now() / 1000);
    const totals = serverTotals();
    const ranked = [1, 2].map(function (sid) {
      return { ServerId: sid, Score: Number((totals.byServer[sid] || {}).totalScore) || 0, Rank: 0 };
    }).sort(function (a, b) { return b.Score - a.Score; });
    ranked.forEach(function (r, i) { r.Rank = i + 1; });
    return [{
      name: "SCFinalSeasonPreActInfoResp",
      obj: {
        EndTime: nowSec + 7 * 86400,
        PartServerIds: [1, 2],
        ServerRankList: ranked,
        ActStartTime: nowSec - 86400,
        MigrateEndTime: nowSec + 2 * 86400,
        SeasonId: Number(seasonState().seasonId) || 2
      }
    }];
  },

  CSFinalSeasonColdResistInfoReq: function (ctx, body) {
    const s = store.get();
    const exp = (Number(s.counters && s.counters.loginDays) || 1) * 10;
    return [{ name: "SCFinalSeasonColdResistInfoResp", obj: { TotalExp: exp, Level: 1, ColdResist: 100 + exp } }];
  },

  // ---- 跨服赛季队伍 ----
  CSSeasonTeamCreateReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const name = String((body && body.TeamName) || "").trim().slice(0, 20);
    if (!name) return [{ name: "SCSeasonTeamCreateResp", obj: { Result: 1 } }];
    const roleId = Number(s.player.roleId);
    const existing = Object.keys(se.teams).map(function (k) { return se.teams[k]; }).find(function (t) { return Number(t.leaderRoleId) === roleId; });
    if (existing) return [{ name: "SCSeasonTeamCreateResp", obj: { Result: 2 } }];
    const teamId = Number(se.nextTeamId) || 5001;
    se.nextTeamId = teamId + 1;
    se.teams[String(teamId)] = {
      teamId: teamId,
      name: name,
      announcement: String((body && body.Announcement) || "").slice(0, 100),
      leaderRoleId: roleId,
      leaderName: s.player.name || "",
      leaderGuildId: s.guild ? Number(s.guild.id) || 0 : 0,
      leaderGuildSimpleName: s.guild ? (s.guild.simpleName || String(s.guild.name || "").slice(0, 2)) : "",
      guildIds: s.guild ? [Number(s.guild.id)] : [],
      flagId: Number(body && body.TeamFlag && body.TeamFlag.FlagId) || 1,
      flagColor: Number(body && body.TeamFlag && body.TeamFlag.ColorId) || 0,
      power: playerCombatScore(s),
      applicants: []
    };
    world.save();
    return [{ name: "SCSeasonTeamCreateResp", obj: { Result: 0 } }];
  },

  CSSeasonTeamFetchListReq2: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const rid = String(s.player.roleId);
    const list = Object.keys(se.teams).map(function (k) { return seasonTeamSimpleObj(se.teams[k]); });
    return [{
      name: "SCSeasonTeamFetchListResp2",
      obj: { TeamList: list, ApplyingTeamIds: (se.teamApply[rid] || []).map(Number) }
    }];
  },

  CSFetchSeasonTeamInfoReq: function (ctx, body) {
    const se = seasonTeamsState();
    const teamId = Number(body && body.TeamId) || 0;
    const team = se.teams[String(teamId)] || null;
    return [{
      name: "SCFetchSeasonTeamInfoResp",
      obj: { TeamInfo: team ? seasonTeamSimpleObj(team) : null, LeavingMemberStartSecMap: {}, AddingMemberGuilds: [], AddingMemberStartSec: {} }
    }];
  },

  CSSeasonTeamApplyJoinReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const teamId = Number(body && body.TeamId) || 0;
    const team = se.teams[String(teamId)];
    if (!team) return [{ name: "SCSeasonTeamApplyJoinResp", obj: { Result: 1, TeamId: teamId } }];
    if (!Array.isArray(team.applicants)) team.applicants = [];
    if (team.applicants.indexOf(Number(s.player.roleId)) < 0) team.applicants.push(Number(s.player.roleId));
    const rid = String(s.player.roleId);
    if (!Array.isArray(se.teamApply[rid])) se.teamApply[rid] = [];
    if (se.teamApply[rid].indexOf(teamId) < 0) se.teamApply[rid].push(teamId);
    world.save();
    return [{ name: "SCSeasonTeamApplyJoinResp", obj: { Result: 0, TeamId: teamId } }];
  },

  CSSeasonTeamManageInfoReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const team = Object.keys(se.teams).map(function (k) { return se.teams[k]; }).find(function (t) { return Number(t.leaderRoleId) === Number(s.player.roleId); });
    const applyGuilds = [];
    if (team && Array.isArray(team.applicants)) {
      team.applicants.forEach(function (rid) {
        const entry = realRoleById(rid);
        if (entry && entry.guildId) {
          const g = realGuildEntries().find(function (x) { return Number(x.guildId) === Number(entry.guildId); });
          if (g) applyGuilds.push(guildEntrySimple(g, entry.serverId));
        }
      });
    }
    return [{ name: "SCSeasonTeamManageInfoResp", obj: { ApplyGuilds: applyGuilds, AcceptTimeSec: [] } }];
  },

  CSSeasonTeamRankReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const teams = Object.keys(se.teams).map(function (k) { return se.teams[k]; }).sort(function (a, b) { return (Number(b.power) || 0) - (Number(a.power) || 0); });
    const teamRankList = teams.map(function (t, i) {
      return {
        TeamId: Number(t.teamId),
        Rank: i + 1,
        Score: Number(t.power) || 0,
        TeamFlag: { FlagId: Number(t.flagId) || 1, ColorId: Number(t.flagColor) || 0 },
        TeamName: t.name || "",
        GuildCount: (t.guildIds || []).length
      };
    });
    const guilds = realGuildEntries().slice(0, 50);
    const guildRankList = guilds.map(function (g, i) {
      return {
        GuildId: g.guildId,
        Rank: i + 1,
        Score: g.combat,
        Level: g.level,
        GuildName: g.name,
        GuildSimpleName: g.simpleName,
        GuildFlagId: g.flagId,
        GuildSect: 1,
        GuildBannerColor: 0,
        OrgServerId: g.serverId
      };
    });
    const myTeam = teams.find(function (t) { return Number(t.leaderRoleId) === Number(s.player.roleId); });
    const myGuild = s.guild ? guildRankList.find(function (g) { return Number(g.GuildId) === Number(s.guild.id); }) : null;
    return [{
      name: "SCSeasonTeamRankResp",
      obj: {
        TeamRankList: teamRankList,
        GuildRankList: guildRankList,
        SelfTeamInfo: myTeam ? teamRankList.find(function (x) { return Number(x.TeamId) === Number(myTeam.teamId); }) || null : null,
        SelfGuildInfo: myGuild || null
      }
    }];
  },

  CSSeasonTeamTaskInfoReq: function (ctx, body) {
    const s = store.get();
    const tasks = seasonTeamTasksPublic(s);
    world.saveNow();
    return [{ name: "SCSeasonTeamTaskInfoResp", obj: { Tasks: tasks } }];
  },

  CSGetSeasonTeamTaskRewardReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const rid = String(s.player.roleId);
    if (!se.teamTaskRewards || typeof se.teamTaskRewards !== "object") se.teamTaskRewards = {};
    if (!Array.isArray(se.teamTaskRewards[rid])) se.teamTaskRewards[rid] = [];
    const requested = Array.isArray(body && body.TaskIds) ? body.TaskIds.map(Number) : [];
    const tasks = seasonTeamTasksFor(s);
    const rewards = [];
    requested.forEach(function (tid) {
      const task = tasks.find(function (t) { return Number(t.TaskId) === Number(tid); });
      if (!task || Number(task.Status) !== 1) return;
      config.pairsToItems((task._row && task._row.reward) || []).forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        rewards.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
      });
      if (se.teamTaskRewards[rid].indexOf(Number(tid)) < 0) se.teamTaskRewards[rid].push(Number(tid));
    });
    if (rewards.length) {
      world.saveNow();
      store.save();
    }
    const out = [{
      name: "SCGetSeasonTeamTaskRewardResp",
      obj: { Tasks: seasonTeamTasksPublic(s), Rewards: rewards }
    }];
    if (rewards.length) out.push(itemListPush(s));
    return out;
  },

  CSSeasonTeamRewardReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    if (!se.teamRewardTaken || typeof se.teamRewardTaken !== "object") se.teamRewardTaken = {};
    const rid = String(s.player.roleId);
    const team = seasonTeamForRole(s);
    const ranks = Object.keys(se.teams).map(function (k) { return se.teams[k]; })
      .sort(function (a, b) { return seasonTeamPower(b) - seasonTeamPower(a); });
    const rank = team ? ranks.findIndex(function (t) { return Number(t.teamId) === Number(team.teamId); }) + 1 : 0;
    const guildCount = team ? (team.guildIds || []).length : 0;
    const seasonId = Number(se.seasonId) || Number(world.data().season && world.data().season.seasonId) || 2;
    const rewards = [];
    if (team && rank > 0 && Number(se.teamRewardTaken[rid]) !== seasonId) {
      const rows = config.rawTable("season_tbseasonrewards") || [];
      const row = rows.find(function (r) { return Number(r.player_rank) === rank; }) ||
        rows.find(function (r) { return Number(r.player_rank) === 0; }) || rows[0] || null;
      config.pairsToItems((row && row.reward) || []).forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        rewards.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
      });
      se.teamRewardTaken[rid] = seasonId;
      world.saveNow();
      store.save();
    }
    const out = [{ name: "SCSeasonTeamRewardResp", obj: { GuildCount: guildCount, Rank: rank } }];
    if (rewards.length) out.push(itemListPush(s));
    return out;
  },

  CSSeasonTeamQuitReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const rid = String(s.player.roleId);
    delete se.teamApply[rid];
    Object.keys(se.teams).forEach(function (k) {
      const t = se.teams[k];
      if (Array.isArray(t.applicants)) t.applicants = t.applicants.filter(function (x) { return Number(x) !== Number(s.player.roleId); });
    });
    world.save();
    return [{ name: "SCSeasonTeamQuitResp", obj: {} }];
  },

  CSSeasonTeamModifyNameReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const team = Object.keys(se.teams).map(function (k) { return se.teams[k]; }).find(function (t) { return Number(t.leaderRoleId) === Number(s.player.roleId); });
    if (team) {
      const name = String((body && body.TeamName) || "").trim().slice(0, 20);
      if (name) { team.name = name; world.save(); }
    }
    return [{ name: "SCSeasonTeamModifyNameResp", obj: {} }];
  },

  CSSeasonTeamModifyAnnouncementReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const team = Object.keys(se.teams).map(function (k) { return se.teams[k]; }).find(function (t) { return Number(t.leaderRoleId) === Number(s.player.roleId); });
    if (team) { team.announcement = String((body && body.Announcement) || "").slice(0, 100); world.save(); }
    return [{ name: "SCSeasonTeamModifyAnnouncementResp", obj: {} }];
  },

  CSSeasonTeamModifyFlagReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const team = Object.keys(se.teams).map(function (k) { return se.teams[k]; }).find(function (t) { return Number(t.leaderRoleId) === Number(s.player.roleId); });
    if (team && body && body.TeamFlag) {
      team.flagId = Number(body.TeamFlag.FlagId) || team.flagId;
      team.flagColor = Number(body.TeamFlag.ColorId) || team.flagColor;
      world.save();
    }
    return [{ name: "SCSeasonTeamModifyFlagResp", obj: {} }];
  },

  CSSeasonTeamDissolveReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    Object.keys(se.teams).forEach(function (k) {
      if (Number(se.teams[k].leaderRoleId) === Number(s.player.roleId)) delete se.teams[k];
    });
    world.save();
    return [{ name: "SCSeasonTeamDissolveResp", obj: {} }];
  },

  CSSeasonTeamKickReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const kickGuildId = Number(body && body.KickGuildId) || 0;
    const team = Object.keys(se.teams).map(function (k) { return se.teams[k]; })
      .find(function (t) { return Number(t.leaderRoleId) === Number(s.player.roleId); });
    if (!team || !kickGuildId || kickGuildId === Number(team.leaderGuildId)) {
      return [{ name: "SCSeasonTeamKickResp", obj: { Result: 1, GuildId: kickGuildId } }];
    }
    const before = Array.isArray(team.guildIds) ? team.guildIds.length : 0;
    team.guildIds = (team.guildIds || []).map(Number).filter(function (gid) { return gid !== kickGuildId; });
    if ((team.guildIds || []).length === before) {
      return [{ name: "SCSeasonTeamKickResp", obj: { Result: 1, GuildId: kickGuildId } }];
    }
    team.power = seasonTeamPower(team);
    world.saveNow();
    return [{ name: "SCSeasonTeamKickResp", obj: { Result: 0, GuildId: kickGuildId } }];
  },

  CSSeasonTeamApproveJoinReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const team = Object.keys(se.teams).map(function (k) { return se.teams[k]; }).find(function (t) { return Number(t.leaderRoleId) === Number(s.player.roleId); });
    const targetRoleId = Number(body && body.RoleId) || Number(body && body.ApplyRoleId) || 0;
    if (team && targetRoleId) {
      if (Array.isArray(team.applicants)) team.applicants = team.applicants.filter(function (x) { return Number(x) !== targetRoleId; });
      const entry = realRoleById(targetRoleId);
      if (entry && entry.guildId && (team.guildIds || []).indexOf(entry.guildId) < 0) team.guildIds.push(entry.guildId);
      world.save();
    }
    return [{ name: "SCSeasonTeamApproveJoinResp", obj: {} }];
  },

  CSSeasonTeamCalcelApproveJoinReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const guildId = Number(body && body.OptGuildId) || 0;
    const team = Object.keys(se.teams).map(function (k) { return se.teams[k]; })
      .find(function (t) { return Number(t.leaderRoleId) === Number(s.player.roleId); });
    if (!team || !guildId || guildId === Number(team.leaderGuildId)) {
      return [{ name: "SCSeasonTeamCalcelApproveJoinResp", obj: { Result: 1, OptGuildId: guildId } }];
    }
    const idx = (team.guildIds || []).map(Number).indexOf(guildId);
    if (idx < 0) {
      return [{ name: "SCSeasonTeamCalcelApproveJoinResp", obj: { Result: 1, OptGuildId: guildId } }];
    }
    team.guildIds.splice(idx, 1);
    if (!Array.isArray(team.pendingGuilds)) team.pendingGuilds = [];
    if (team.pendingGuilds.map(Number).indexOf(guildId) < 0) team.pendingGuilds.push(guildId);
    team.power = seasonTeamPower(team);
    world.saveNow();
    return [{ name: "SCSeasonTeamCalcelApproveJoinResp", obj: { Result: 0, OptGuildId: guildId } }];
  },

  CSSeasonTeamCalcelDissolveReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const team = Object.keys(se.teams).map(function (k) { return se.teams[k]; })
      .find(function (t) { return Number(t.leaderRoleId) === Number(s.player.roleId); });
    if (!team || !(Number(team.dissolveStartSec) > 0)) {
      return [{ name: "SCSeasonTeamCalcelDissolveResp", obj: { Result: 1 } }];
    }
    team.dissolveStartSec = 0;
    team.dissolveCanceledAt = Date.now();
    world.saveNow();
    return [{ name: "SCSeasonTeamCalcelDissolveResp", obj: { Result: 0 } }];
  },

  CSSeasonTeamCalcelJoinReq: function (ctx, body) {
    const s = store.get();
    const se = seasonTeamsState();
    const rid = String(s.player.roleId);
    delete se.teamApply[rid];
    const teamId = Number(body && body.TeamId) || 0;
    const team = se.teams[String(teamId)];
    if (team && Array.isArray(team.applicants)) team.applicants = team.applicants.filter(function (x) { return Number(x) !== Number(s.player.roleId); });
    world.save();
    return [{ name: "SCSeasonTeamCalcelJoinResp", obj: {} }];
  },

  // ---- 道侣 / 双修 / 离婚 ----
  CSQueryCoupleInfoReq: function (ctx, body) {
    const s = store.get();
    ensureCouple(s);
    store.save();
    return [coupleInfoPush(s, ctx)];
  },

  CSInviteToBeCoupleReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const targetId = Number(body && body.RoleId) || 0;
    const content = String((body && body.Content) || "");
    if (targetId > 0 && targetId !== Number(s.player.roleId) && !Number(c.partnerRoleId)) {
      const targetInfo = offlinePlayerInfo(targetId);
      if (targetInfo && targetInfo.state) {
        const tc = ensureCouple(targetInfo.state);
        if (!Number(tc.partnerRoleId)) {
          c.invites = c.invites.filter(function (r) { return Number(r.roleId) !== targetId; });
          c.invites.push({ roleId: targetId, name: targetInfo.state.player.name || "", content: content, ts: Date.now() });
          withOtherState(targetId, function (ts) {
            const t2 = ensureCouple(ts);
            t2.receivedInvites = t2.receivedInvites.filter(function (r) { return Number(r.roleId) !== Number(s.player.roleId) || r.share; });
            t2.receivedInvites.push({ roleId: Number(s.player.roleId), name: s.player.name || "", content: content, ts: Date.now() });
          });
          store.save();
        }
      }
    }
    return [{ name: "SCInviteToBeCoupleResp", obj: {} }];
  },

  CSInviteToBeCoupleFromShareReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const targetId = Number(body && body.RoleId) || 0;
    const content = String((body && body.Context) || "");
    const limit = Number(shuangxiuConstant().shuangxiu_share_invite_limit) || 3;
    if (targetId > 0 && targetId !== Number(s.player.roleId) && c.shareInvites.length < limit) {
      const targetInfo = offlinePlayerInfo(targetId);
      if (targetInfo && targetInfo.state) {
        c.shareInvites = c.shareInvites.filter(function (r) { return Number(r.roleId) !== targetId; });
        c.shareInvites.push({ roleId: targetId, name: targetInfo.state.player.name || "", content: content, ts: Date.now() });
        withOtherState(targetId, function (ts) {
          const t2 = ensureCouple(ts);
          t2.receivedInvites = t2.receivedInvites.filter(function (r) { return !(r.share && Number(r.roleId) === Number(s.player.roleId)); });
          t2.receivedInvites.push({ roleId: Number(s.player.roleId), name: s.player.name || "", content: content, ts: Date.now(), share: true });
        });
        store.save();
      }
    }
    return [{ name: "SCInviteToBeCoupleFromShareResp", obj: {} }];
  },

  CSAgreeToBeCoupleReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const targetId = Number(body && body.RoleId) || 0;
    const selfId = Number(s.player.roleId);
    const invite = c.receivedInvites.find(function (r) { return Number(r.roleId) === targetId; });
    let ok = false;
    if (targetId > 0 && targetId !== selfId && invite && !Number(c.partnerRoleId)) {
      const targetInfo = offlinePlayerInfo(targetId);
      if (targetInfo && targetInfo.state) {
        const tc = ensureCouple(targetInfo.state);
        if (!Number(tc.partnerRoleId)) {
          const now = Date.now();
          const progress = Math.max(Number(c.progress) || 0, Number(tc.progress) || 0, 0);
          withOtherState(targetId, function (ts) {
            const t2 = ensureCouple(ts);
            t2.partnerRoleId = selfId;
            t2.partnerName = s.player.name || "";
            t2.startTime = now;
            t2.progress = progress;
            t2.divorceStatus = 0;
            t2.invites = [];
            t2.receivedInvites = [];
            t2.shareInvites = [];
          });
          c.partnerRoleId = targetId;
          c.partnerName = targetInfo.state.player.name || "";
          c.startTime = now;
          c.progress = progress;
          c.divorceStatus = 0;
          c.invites = [];
          c.receivedInvites = [];
          c.shareInvites = [];
          ok = true;
          store.save();
          if (ctx && typeof ctx.pushToRole === "function") {
            const pst = offlinePlayerInfo(targetId);
            if (pst && pst.state) ctx.pushToRole(targetId, [coupleInfoPush(pst.state, ctx)]);
          }
        }
      }
    }
    const out = [{ name: "SCAgreeToBeCoupleResp", obj: {} }];
    if (ok) out.push(coupleInfoPush(s, ctx));
    return out;
  },

  CSRejectToBeCoupleReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const targetId = Number(body && body.RoleId) || 0;
    c.receivedInvites = c.receivedInvites.filter(function (r) { return Number(r.roleId) !== targetId; });
    c.invites = c.invites.filter(function (r) { return Number(r.roleId) !== targetId; });
    withOtherState(targetId, function (ts) {
      const t2 = ensureCouple(ts);
      t2.invites = t2.invites.filter(function (r) { return Number(r.roleId) !== Number(s.player.roleId); });
      t2.receivedInvites = t2.receivedInvites.filter(function (r) { return Number(r.roleId) !== Number(s.player.roleId); });
    });
    store.save();
    return [{ name: "SCRejectToBeCoupleResp", obj: {} }];
  },

  CSCancelCoupleInvitationReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const targetId = Number(body && body.RoleId) || 0;
    const existed = c.invites.some(function (r) { return Number(r.roleId) === targetId; });
    c.invites = c.invites.filter(function (r) { return Number(r.roleId) !== targetId; });
    withOtherState(targetId, function (ts) {
      const t2 = ensureCouple(ts);
      t2.receivedInvites = t2.receivedInvites.filter(function (r) { return Number(r.roleId) !== Number(s.player.roleId); });
    });
    const items = [];
    if (existed) {
      // 取消邀请返还刷新道具（若常量配置了）。
      const refreshItem = Number(shuangxiuConstant().shuangxiu_refresh_item) || 0;
      if (refreshItem > 0) {
        addItem(s, refreshItem, 1);
        items.push({ ItemId: refreshItem, ItemNum: 1 });
      }
    }
    store.save();
    const out = [{ name: "SCCancelCoupleInvitationResp", obj: { Items: items } }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSRejectCoupleShareInviteReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const ids = Array.isArray(body && body.RejectRoleIdList) ? body.RejectRoleIdList.map(Number) : [];
    c.receivedInvites = c.receivedInvites.filter(function (r) {
      return !(r.share && ids.indexOf(Number(r.roleId)) >= 0);
    });
    c.shareInvites = c.shareInvites.filter(function (r) { return ids.indexOf(Number(r.roleId)) < 0; });
    store.save();
    return [{ name: "SCRejectCoupleShareInviteResp", obj: {} }];
  },

  CSSendGiftToCoupleReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const partnerId = Number(c.partnerRoleId) || 0;
    let addProgress = 0;
    if (partnerId > 0) {
      const items = (body && body.Items) || {};
      let totalCount = 0;
      const spend = [];
      Object.keys(items).forEach(function (k) {
        const iid = Number(k) || 0;
        const cnt = Math.max(0, Number(items[k]) || 0);
        if (iid > 0 && cnt > 0 && (Number(s.items[String(iid)]) || 0) >= cnt) {
          spend.push({ id: iid, cnt: cnt });
          totalCount += cnt;
        }
      });
      if (totalCount > 0) {
        spend.forEach(function (it) {
          const left = (Number(s.items[String(it.id)]) || 0) - it.cnt;
          if (left > 0) s.items[String(it.id)] = left; else delete s.items[String(it.id)];
          progressTrack.trackItemSpent(s, it.id, it.cnt);
        });
        addProgress = Math.max(1, totalCount * 2);
        const newProgress = (Number(c.progress) || 0) + addProgress;
        c.progress = newProgress;
        c.sendGiftCount = (Number(c.sendGiftCount) || 0) + 1;
        c.lastGiftTime = Date.now();
        c.gifts.push({ roleId: Number(s.player.roleId), ts: Date.now(), progress: newProgress });
        if (c.gifts.length > 100) c.gifts = c.gifts.slice(-100);
        const partnerFrames = withOtherState(partnerId, function (ts) {
          const hudBefore = hudSnapshot(ts);
          const oldApprenticeIds = new Set((ts.apprentices || []).map(function (a) { return Number(a && a.id) || 0; }));
          spend.forEach(function (it) { addItem(ts, it.id, it.cnt); });
          const t2 = ensureCouple(ts);
          t2.progress = newProgress;
          t2.gifts.push({ roleId: Number(s.player.roleId), ts: Date.now(), progress: newProgress });
          if (t2.gifts.length > 100) t2.gifts = t2.gifts.slice(-100);
          t2.sendGiftCount = (Number(t2.sendGiftCount) || 0) + 1;
          const frames = hudDiffFrames(ts, hudBefore);
          const newApps = (ts.apprentices || []).filter(function (a) {
            return a && !oldApprenticeIds.has(Number(a.id) || 0);
          });
          if (newApps.length) frames.push(autoApprenticeUpdateFrame(ts, newApps));
          frames.push(coupleInfoPush(ts, ctx));
          return frames;
        });
        store.save();
        if (ctx && typeof ctx.pushToRole === "function" && Array.isArray(partnerFrames) && partnerFrames.length) {
          ctx.pushToRole(partnerId, partnerFrames);
        }
      }
    }
    const out = [{ name: "SCSendGiftToCoupleResp", obj: { AddProgress: addProgress, Progress: Number(c.progress) || 0 } }];
    if (addProgress > 0) out.push(itemListPush(s));
    return out;
  },

  CSCoupleAddMutualAidReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const partnerId = Number(c.partnerRoleId) || 0;
    let ownBuildFrames = [];
    if (partnerId > 0) {
      const aidType = Number(body && body.AidType) || 0;
      const buildingId = Number(body && body.BuildingId) || 0;
      const now = Date.now();
      const reduceMs = Math.min(30 * 60 * 1000, 5 * 60 * 1000 + Math.floor((Number(c.progress) || 0) / 10) * 60 * 1000);
      let reduced = 0;
      const tryReduce = function (st) {
        if (!buildingId || !Array.isArray(st.buildings)) return 0;
        const b = st.buildings.find(function (x) { return Number(x.id) === buildingId; });
        if (!b || !(Number(b.upgradeEnd) > now)) return 0;
        const left = Number(b.upgradeEnd) - now;
        const cut = Math.min(left, reduceMs);
        b.upgradeEnd = Number(b.upgradeEnd) - cut;
        return cut;
      };
      let partnerFrames = [];
      withOtherState(partnerId, function (ts) {
        const beforeBuildings = buildingSnapshotMap(ts);
        const hudBefore = hudSnapshot(ts);
        const oldAppIds = new Set((ts.apprentices || []).map(function (a) { return Number(a && a.id) || 0; }));
        reduced = tryReduce(ts);
        const t2 = ensureCouple(ts);
        t2.helpMutualAidCount = (Number(t2.helpMutualAidCount) || 0) + 1;
        const completed = reduced ? settleExpiredBuildings(ts, now) : [];
        if (reduced) {
          const changed = evaluateTasks(ts);
          if (changed.length) store.save();
          buildingChangeFrames(ts, beforeBuildings, completed, true).forEach(function (f) { partnerFrames.push(f); });
          const newApps = (ts.apprentices || []).filter(function (a) {
            return a && !oldAppIds.has(Number(a.id) || 0);
          });
          if (newApps.length) partnerFrames.push(autoApprenticeUpdateFrame(ts, newApps));
          hudDiffFrames(ts, hudBefore).forEach(function (f) {
            if (!partnerFrames.some(function (x) { return x.name === f.name; })) partnerFrames.push(f);
          });
        }
        partnerFrames.push(coupleInfoPush(ts, ctx));
        return null;
      });
      if (!reduced) {
        const beforeBuildings = buildingSnapshotMap(s);
        const hudBefore = hudSnapshot(s);
        const ownReduced = tryReduce(s);
        if (ownReduced) {
          const completed = settleExpiredBuildings(s, now);
          evaluateTasks(s);
          buildingChangeFrames(s, beforeBuildings, completed, true).forEach(function (f) { ownBuildFrames.push(f); });
          hudDiffFrames(s, hudBefore).forEach(function (f) {
            if (!ownBuildFrames.some(function (x) { return x.name === f.name; })) ownBuildFrames.push(f);
          });
        }
      }
      c.mutualAidCount = (Number(c.mutualAidCount) || 0) + 1;
      c.lastAidTime = now;
      store.save();
      if (ctx && typeof ctx.pushToRole === "function" && partnerFrames.length) {
        ctx.pushToRole(partnerId, partnerFrames);
      }
    }
    return [{ name: "SCCoupleAddMutualAidResp", obj: {} }].concat(ownBuildFrames).concat([coupleInfoPush(s, ctx)]);
  },

  CSHelpCoupleReduceTimeReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const partnerId = Number(c.partnerRoleId) || 0;
    if (partnerId > 0) {
      const now = Date.now();
      const reduceMs = Math.min(30 * 60 * 1000, 5 * 60 * 1000 + Math.floor((Number(c.progress) || 0) / 10) * 60 * 1000);
      let partnerFrames = [];
      withOtherState(partnerId, function (ts) {
        const beforeBuildings = buildingSnapshotMap(ts);
        const hudBefore = hudSnapshot(ts);
        const oldAppIds = new Set((ts.apprentices || []).map(function (a) { return Number(a && a.id) || 0; }));
        let best = null;
        (ts.buildings || []).forEach(function (b) {
          if (Number(b.upgradeEnd) > now && (!best || Number(b.upgradeEnd) < Number(best.upgradeEnd))) best = b;
        });
        if (best) {
          const left = Number(best.upgradeEnd) - now;
          best.upgradeEnd = Number(best.upgradeEnd) - Math.min(left, reduceMs);
          const completed = settleExpiredBuildings(ts, now);
          const changed = evaluateTasks(ts);
          if (changed.length) store.save();
          buildingChangeFrames(ts, beforeBuildings, completed, true).forEach(function (f) { partnerFrames.push(f); });
          const newApps = (ts.apprentices || []).filter(function (a) {
            return a && !oldAppIds.has(Number(a.id) || 0);
          });
          if (newApps.length) partnerFrames.push(autoApprenticeUpdateFrame(ts, newApps));
          hudDiffFrames(ts, hudBefore).forEach(function (f) {
            if (!partnerFrames.some(function (x) { return x.name === f.name; })) partnerFrames.push(f);
          });
        }
        const t2 = ensureCouple(ts);
        t2.helpMutualAidCount = (Number(t2.helpMutualAidCount) || 0) + 1;
        partnerFrames.push(coupleInfoPush(ts, ctx));
        return null;
      });
      c.mutualAidCount = (Number(c.mutualAidCount) || 0) + 1;
      c.lastAidTime = now;
      store.save();
      if (ctx && typeof ctx.pushToRole === "function" && partnerFrames.length) {
        ctx.pushToRole(partnerId, partnerFrames);
      }
    }
    return [{ name: "SCHelpCoupleReduceTimeResp", obj: {} }, coupleInfoPush(s, ctx)];
  },

  CSChooseCoupleTitleReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const rewardId = Number(body && body.RewardId) || 0;
    const groupId = Number(body && body.GroupId) || 1;
    const rows = config.rawTable("shuangxiu_tbshuangxiuachievement") || [];
    const row = rows.find(function (r) { return Number(r.id) === rewardId; });
    let items = [];
    if (row && c.recivedRewards.indexOf(rewardId) < 0) {
      const func = Number(row.func) || 0;
      const para = Number(row.func_para) || 0;
      let eligible = false;
      if (func === 1) eligible = Number(c.partnerRoleId) > 0;
      else if (func === 2) eligible = Number(c.partnerRoleId) > 0 && (Number(c.progress) || 0) >= para;
      else if (func === 3) eligible = (Number(c.divorceCount) || 0) >= para;
      if (eligible) {
        const pairs = groupId === 2 ? (row.reward2 || []) : (row.reward1 || []);
        items = config.pairsToItems(pairs);
        items.forEach(function (it) { addItem(s, it.ItemId, it.ItemNum); });
        c.recivedRewards.push(rewardId);
        c.title = rewardId;
        store.save();
      }
    }
    const out = [{ name: "SCChooseCoupleTitleResp", obj: { Items: items } }];
    if (items.length) out.push(itemListPush(s));
    out.push(coupleInfoPush(s, ctx));
    return out;
  },

  CSStartCoupleFairyBoatReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    if (Number(c.partnerRoleId) > 0) {
      const now = Date.now();
      const map = config.rawTable("shuangxiu_tbshuangxiueffect") || [];
      const effect = map.find(function (r) { return Number(r.shuangxiu_id) === 3001; });
      const para = effect && Array.isArray(effect.para) && effect.para.length ? Number(effect.para[0]) : 0;
      const cfgRows = config.rawTable("shuangxiu_tbshuangxiucfg") || [];
      const cfg = cfgRows.find(function (r) { return Number(r.id) === 3001; }) || {};
      const durSec = Number(shuangxiuConstant().shuangxiu_xianzhou_time) || 60;
      const slg = s.slg || {};
      c.boat = {
        nodeId: 1,
        cfgId: Number(cfg.id) || 3001,
        startTime: now,
        endTime: now + Math.max(10, durSec) * 1000,
        totalTimeMs: Math.max(10, durSec) * 1000,
        rewards: shuangxiuConstant().shuangxiu_xianzhou_reward || [],
        ownerRoleId: Number(s.player.roleId),
        x: Number(slg.x) || 15,
        y: Number(slg.y) || 15,
        boatIdx: 1,
        refreshCount: 0
      };
      if (para > 0 && Number(c.progress) < para) {
        c.boat = {};
      }
      store.save();
      if (ctx && typeof ctx.pushToRole === "function") {
        const pst = offlinePlayerInfo(c.partnerRoleId);
        if (pst && pst.state) ctx.pushToRole(c.partnerRoleId, [coupleInfoPush(pst.state, ctx)]);
      }
    }
    return [{ name: "SCStartCoupleFairyBoatResp", obj: {} }, coupleInfoPush(s, ctx)];
  },

  CSJoinCoupleFairyBoatReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const partnerId = Number(body && body.CoupleRoleId) || Number(c.partnerRoleId) || 0;
    const info = offlinePlayerInfo(partnerId);
    let boat = null;
    if (info && info.state) {
      const oc = ensureCouple(info.state);
      if (oc.boat && Number(oc.boat.endTime) > 0) boat = coupleBoatObj(info.state, s, ctx);
    }
    if (!boat && Number(c.partnerRoleId) > 0) {
      if (!c.boat || !Number(c.boat.endTime)) {
        const now = Date.now();
        const durSec = Number(shuangxiuConstant().shuangxiu_xianzhou_time) || 60;
        const slg = s.slg || {};
        c.boat = {
          nodeId: 1, cfgId: 3001, startTime: now, endTime: now + Math.max(10, durSec) * 1000,
          totalTimeMs: Math.max(10, durSec) * 1000, rewards: shuangxiuConstant().shuangxiu_xianzhou_reward || [],
          ownerRoleId: Number(s.player.roleId), x: Number(slg.x) || 15, y: Number(slg.y) || 15, boatIdx: 1, refreshCount: 0
        };
        store.save();
      }
      boat = coupleBoatObj(s, null, ctx);
    }
    return [{ name: "SCJoinCoupleFairyBoatResp", obj: { Boat: boat || {} } }];
  },

  CSChangeCoupleFairyBoatReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const partnerId = Number(body && body.CoupleRoleId) || Number(c.partnerRoleId) || 0;
    const targetOwner = (function () {
      if (partnerId > 0 && partnerId !== Number(s.player.roleId)) {
        const info = offlinePlayerInfo(partnerId);
        if (info && info.state) return info.state;
      }
      return s;
    })();
    const changed = withOtherState(Number(targetOwner.player.roleId), function (ts) {
      const t2 = ensureCouple(ts);
      if (!t2.boat || !Number(t2.boat.endTime)) {
        const now = Date.now();
        const durSec = Number(shuangxiuConstant().shuangxiu_xianzhou_time) || 60;
        const slg = ts.slg || {};
        t2.boat = {
          nodeId: 1, cfgId: 3001, startTime: now, endTime: now + Math.max(10, durSec) * 1000,
          totalTimeMs: Math.max(10, durSec) * 1000, rewards: shuangxiuConstant().shuangxiu_xianzhou_reward || [],
          ownerRoleId: Number(ts.player.roleId), x: Number(slg.x) || 15, y: Number(slg.y) || 15, boatIdx: 1, refreshCount: 0
        };
      } else {
        const now = Date.now();
        t2.boat.refreshCount = (Number(t2.boat.refreshCount) || 0) + 1;
        t2.boat.x = (Number(t2.boat.x) || 15) + 1;
        t2.boat.y = (Number(t2.boat.y) || 15) + 1;
        const durSec = Number(shuangxiuConstant().shuangxiu_xianzhou_time) || 60;
        t2.boat.startTime = now;
        t2.boat.endTime = now + Math.max(10, durSec) * 1000;
      }
      return coupleBoatObj(ts, targetOwner === s ? null : s, ctx);
    });
    store.save();
    return [{ name: "SCChangeCoupleFairyBoatResp", obj: { Boat: changed || {} } }];
  },

  // ---- 道侣离婚 ----
  CSStartToDivorceReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const partnerId = Number(c.partnerRoleId) || 0;
    if (partnerId > 0) {
      c.divorceStatus = 1;
      withOtherState(partnerId, function (ts) {
        const t2 = ensureCouple(ts);
        t2.divorceStatus = 1;
      });
      store.save();
      if (ctx && typeof ctx.pushToRole === "function") {
        const pst = offlinePlayerInfo(partnerId);
        if (pst && pst.state) ctx.pushToRole(partnerId, [coupleInfoPush(pst.state, ctx)]);
      }
    }
    return [{ name: "SCStartToDivorceResp", obj: {} }, coupleInfoPush(s, ctx)];
  },

  CSAgreeToDivorceReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const partnerId = Number(c.partnerRoleId) || 0;
    let ok = false;
    if (partnerId > 0) {
      const now = Date.now();
      const selfId = Number(s.player.roleId);
      withOtherState(partnerId, function (ts) {
        const t2 = ensureCouple(ts);
        t2.divorceCount = (Number(t2.divorceCount) || 0) + 1;
        t2.partnerRoleId = 0;
        t2.partnerName = "";
        t2.startTime = 0;
        t2.progress = 0;
        t2.divorceStatus = 0;
        t2.boat = {};
        t2.lastDivorceTime = now;
        t2.gifts = [];
      });
      c.divorceCount = (Number(c.divorceCount) || 0) + 1;
      c.partnerRoleId = 0;
      c.partnerName = "";
      c.startTime = 0;
      c.progress = 0;
      c.divorceStatus = 0;
      c.boat = {};
      c.gifts = [];
      c.lastDivorceTime = now;
      ok = true;
      store.save();
      if (ctx && typeof ctx.pushToRole === "function") {
        const pst = offlinePlayerInfo(partnerId);
        if (pst && pst.state) ctx.pushToRole(partnerId, [coupleInfoPush(pst.state, ctx)]);
      }
    }
    const out = [{ name: "SCAgreeToDivorceResp", obj: {} }];
    if (ok) out.push(coupleInfoPush(s, ctx));
    return out;
  },

  CSRejectToDivorceReq: function (ctx, body) {
    const s = store.get();
    const c = ensureCouple(s);
    const partnerId = Number(c.partnerRoleId) || 0;
    if (partnerId > 0) {
      c.divorceStatus = 0;
      withOtherState(partnerId, function (ts) {
        const t2 = ensureCouple(ts);
        t2.divorceStatus = 0;
      });
      store.save();
    }
    return [{ name: "SCRejectToDivorceResp", obj: {} }, coupleInfoPush(s, ctx)];
  },

  // ---- chat: IM is external in the original game; acknowledge locally ----
  CSChatReadyReq: function (ctx, body) {
    const s = store.get();
    const c = ensureChatStructure(s);
    c.ready = true;
    c.readyAt = Date.now();
    store.save();
    return [{ name: "SCChatReadyResp", obj: {} }];
  },

  CSSendChatMessageReq: function (ctx, body) {
    const s = store.get();
    const b = body || {};
    const cp = b.CommonPart || {};
    const content = String(cp.content || "");
    if (content.length > 2000) {
      return [{ name: "SCSendChatMessageResp", obj: { ErrCode: 2 } }];
    }
    if (s && content.length > 0) {
      const cst = ensureChatStructure(s);
      cst.messages.push({
        id: cst.nextId++,
        msgType: Number(b.MsgType) || 0,
        channelType: Number(cp.channelType) || 0,
        channelId: String(cp.channelId || ""),
        content: content,
        senderUserId: Number(s.player.roleId),
        senderName: s.player.name || "",
        ts: Date.now()
      });
      if (cst.messages.length > 100) cst.messages = cst.messages.slice(-100);
      store.save();
      try { chat.publishGameMessage(ctx, b, cp); } catch (e) { /* chat push failure must not block ack */ }
    }
    return [{ name: "SCSendChatMessageResp", obj: { ErrCode: 0 } }];
  },

  CSSendTransmissionMsg: function (ctx, body) {
    const s = store.get();
    const msg = String((body && body.Msg) || "").trim();
    if (!msg || msg.length > 2000) {
      return [{ name: "SCSendTransmissionMsg", obj: { Result: msg ? 2 : 1, Msg: msg.slice(0, 2000) } }];
    }
    const cst = ensureChatStructure(s);
    cst.messages.push({
      id: cst.nextId++,
      msgType: 0,
      channelType: 0,
      channelId: "transmission",
      content: msg,
      senderUserId: Number(s.player.roleId),
      senderName: s.player.name || "",
      ts: Date.now()
    });
    if (cst.messages.length > 100) cst.messages = cst.messages.slice(-100);
    bumpCounter(s, "chatTransmission", 1);
    store.save();
    try {
      chat.publishGameMessage(ctx, { MsgType: 0, CommonPart: { channelType: 0, channelId: "transmission", content: msg } }, { channelType: 0, channelId: "transmission", content: msg });
    } catch (e) { /* broadcast failure must not block ack */ }
    return [{ name: "SCSendTransmissionMsg", obj: { Result: 0, Msg: msg } }];
  },

  // ---- 聚灵阵境界奖励 (TbBuildingV2Jingjie.jingjie_reward) ----
  CSGetBuildingJingJieRewardsReq: function (ctx, body) {
    const s = store.get();
    const level = Number(body && body.BuildingLevel) || 0;
    const rows = jingJieRows();
    const row = rows.find(function (r) { return Number(r && r.id) === level; }) || null;
    const rewardPairs = row && Array.isArray(row.jingjie_reward) ? row.jingjie_reward : [];
    if (!Array.isArray(s.buildingJingJieRewarded)) s.buildingJingJieRewarded = [];
    const clubLv = buildingLevel(s, 1001);
    const already = s.buildingJingJieRewarded.map(Number).indexOf(level) >= 0;
    if (!(level > 0) || !row || !rewardPairs.length || clubLv < level || already) {
      return [
        { name: "SCGetBuildingJingJieRewardsResp", obj: { BuildingLevel: level, Items: [] } },
        jingJieNotifyFrame(s)
      ];
    }
    const items = config.pairsToItems(rewardPairs).filter(function (it) {
      return Number(it.ItemId) > 0 && Number(it.ItemNum) > 0;
    });
    if (!items.length) {
      return [
        { name: "SCGetBuildingJingJieRewardsResp", obj: { BuildingLevel: level, Items: [] } },
        jingJieNotifyFrame(s)
      ];
    }
    const granted = [];
    items.forEach(function (it) {
      addItem(s, it.ItemId, it.ItemNum);
      granted.push({ ItemId: Number(it.ItemId), ItemNum: Number(it.ItemNum) });
    });
    s.buildingJingJieRewarded.push(level);
    const changed = evaluateTasks(s);
    store.save();
    const out = [
      { name: "SCGetBuildingJingJieRewardsResp", obj: { BuildingLevel: level, Items: granted } },
      jingJieNotifyFrame(s),
      itemListPush(s)
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  // ---- buildings: real persisted state ----
  CSBuildingInitV2: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.BuildingId) || 0;
    const sys = id > 0 ? config.buildingSystem(id) : null;
    let created = false;
    if (sys && !s.buildings.some(function (b) { return Number(b.id) === id; })) {
      s.buildings.push({
        id: id, level: 1, lastCollect: Date.now(), upgradeEnd: 0, clickCount: 0,
        order: s.buildings.length, fairys: [], apprentices: [], modules: {}
      });
      created = true;
      store.save();
    }
    const changed = evaluateTasks(s);
    if (changed.length) store.save();
    const out = [
      { name: "SCBuildingInitV2", obj: { BuildingId: id } },
      { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) }
    ];
    if (created) {
      out.push({ name: "SCBuildingRefreshV2", obj: { Id: id, Reason: BUILDING_REFRESH_REASON_LEVELUP } });
      if (buildingNeedsDiscipleRefreshFrame(id)) {
        out.push({ name: "SCBuildingChangeApprenticeV2", obj: { BuildingIds: [id] } });
      }
    }
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSBuildingCollectV2: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.Id) || 0;
    const now = Date.now();
    const targets = id > 0
      ? s.buildings.filter(function (x) { return Number(x.id) === id; })
      : s.buildings.slice();
    const results = [];
    let anyCollected = false;
    targets.forEach(function (b) {
      if (!b) return;
      const lv = Number(b.level) || 1;
      const elapsed = Math.max(0, now - (Number(b.lastCollect) || now));
      // One production payout per five minutes, capped at 8 hours. Anything
      // shorter than a full 5-minute cycle yields nothing (otherwise spamming
      // the request would pay out the minimum factor on every call).
      const factor = Math.max(0, Math.min(96, Math.floor(elapsed / 300000)));
      const sys = config.buildingSystem(b.id);
      const proId = Number(sys && sys.pro_id) || 0;
      const items = [];
      if (factor > 0 && proId > 0) {
        const amount = 50 * lv * factor;
        addItem(s, proId, amount);
        items.push({ ItemId: proId, ItemNum: amount });
        b.lastCollect = now;
        anyCollected = true;
      }
      if (id > 0 || items.length) {
        results.push({ BuildingId: Number(b.id), Items: items });
      }
    });
    if (id > 0 && !results.length) {
      results.push({ BuildingId: id, Items: [] });
    }
    if (anyCollected || id > 0) store.save();
    const changed = (id > 0 || anyCollected) ? evaluateTasks(s) : [];
    if (changed.length) store.save();
    const out = [{
      name: "SCBuildingCollectV2",
      obj: { BuildingResults: results, IsAutoCollect: false }
    }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    out.push({ name: "SCBuildingInfoV2", obj: buildingInfoObj(s) });
    return out;
  },

  CSBuildingLevelUpV2: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.Id) || 0;
    const instant = !!(body && body.Instant);
    let b = buildingRow(s, id);
    const sys = config.buildingSystem(id);
    let completed = false;
    let started = false;
    let oldLevel = b ? (Number(b.level) || 0) : 0;
    let newLevel = oldLevel;
    let rewardItems = [];

    // Already upgrading: never restart or double-charge. An explicit
    // Instant=true request still finishes the pending upgrade (same remaining
    // time lingyu price as CSBuildingSpeedUpV2's Lingyu path) instead of being
    // silently ignored.
    if (b && Number(b.upgradeEnd) > 0) {
      if (instant) {
        const now = Date.now();
        const leftMs = Math.max(0, Number(b.upgradeEnd) - now);
        const price = lingyuPriceForMs(leftMs);
        if (price <= 0 || (Number(s.items["2"]) || 0) >= price) {
          if (price > 0) {
            const leftLingyu = (Number(s.items["2"]) || 0) - price;
            if (leftLingyu > 0) s.items["2"] = leftLingyu; else delete s.items["2"];
            progressTrack.trackItemSpent(s, 2, price);
          }
          const res = completeBuildingUpgrade(s, b);
          completed = res.changed;
          oldLevel = res.oldLevel;
          newLevel = res.newLevel;
          rewardItems = res.items;
          store.save();
        }
      }
    } else if (b || sys) {
      const type = sys ? Number(sys.type) || 0 : 0;
      const curLv = b ? (Number(b.level) || 0) : 0;
      if (curLv < config.roleRealmMax()) {
        const row = type ? config.buildingLevelUp(type, curLv) : null;
        let consume = row ? config.pairsToItems(row.consume || []) : [{ ItemId: 3, ItemNum: 5 * (curLv || 1) }];
        const duration = row ? Math.max(0, Number(row.time) || 0) : 0;
        const canAfford = consume.every(function (it) {
          return (Number(s.items[String(it.ItemId)]) || 0) >= Number(it.ItemNum);
        });
        // 灵玉立即完成：与客户端 GetLingyuPriceByMilliseconds 同一套 quick_cost/quick_time 公式。
        const lingyuCost = instant ? lingyuPriceForMs(duration) : 0;
        const canPayInstant = lingyuCost <= 0 || (Number(s.items["2"]) || 0) >= lingyuCost;
        const nowMs = Date.now();
        const activeUpgrades = (s.buildings || []).filter(function (x) {
          return x && Number(x.upgradeEnd) > nowMs;
        }).length;
        const queueLimit = Math.max(1, buildQueue.buildingQueueCount(s, config, nowMs));
        const queueBlocked = !instant && duration > 0 && activeUpgrades >= queueLimit;
        if (canAfford && canPayInstant && !queueBlocked) {
          if (!b) {
            b = {
              id: id, level: 0, lastCollect: Date.now(), upgradeEnd: 0, clickCount: 0,
              order: s.buildings.length, fairys: [], apprentices: [], modules: {}
            };
            s.buildings.push(b);
          }
          consume.forEach(function (it) {
            const key = String(it.ItemId);
            const left = (Number(s.items[key]) || 0) - Number(it.ItemNum);
            if (left > 0) s.items[key] = left; else delete s.items[key];
            progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
          });
          if (lingyuCost > 0) {
            const leftLingyu = (Number(s.items["2"]) || 0) - lingyuCost;
            if (leftLingyu > 0) s.items["2"] = leftLingyu; else delete s.items["2"];
            progressTrack.trackItemSpent(s, 2, lingyuCost);
          }
          oldLevel = curLv;
          if (instant || duration <= 0) {
            const res = completeBuildingUpgrade(s, b);
            completed = res.changed;
            oldLevel = res.oldLevel;
            newLevel = res.newLevel;
            rewardItems = res.items;
          } else {
            // Timed upgrade: level stays old until the client sends
            // CSSpiritBuildingExpand after the countdown ends.
            b.upgradeEnd = Date.now() + duration;
            newLevel = curLv;
            started = true;
          }
          store.save();
        }
      }
    }

    const changed = evaluateTasks(s);
    if (completed || started || changed.length) store.save();
    // Send building data BEFORE SCBuildingLevelUpV2: the client's panel
    // handler reads UpgradeEndTime from BuildingData when LEVEL_UP fires.
    const out = [
      { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) },
      { name: "SCBuildingLevelUpV2", obj: { Id: id } }
    ];
    if (completed) {
      out.push({ name: "SCBuildingRefreshV2", obj: { Id: id, Reason: BUILDING_REFRESH_REASON_LEVELUP } });
      if (buildingNeedsDiscipleRefreshFrame(id)) {
        out.push({ name: "SCBuildingChangeApprenticeV2", obj: { BuildingIds: [id] } });
      }
    }
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    out.push({ name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } });
    if (completed) {
      pushBuildingCompletionSideEffects(s, out, id, oldLevel, newLevel);
    }
    return out;
  },

  // Timer finished: client sends CSSpiritBuildingExpand (BuildingCSMgr.SendUpgradeBuilding)
  // to collect the finished upgrade and play the completion animation.
  CSSpiritBuildingExpand: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.BuildingId) || 0;
    const b = buildingRow(s, id);
    const now = Date.now();
    let completed = false;
    let oldLevel = b ? (Number(b.level) || 0) : 0;
    let newLevel = oldLevel;
    const activeUpgrade = !!(b && Number(b.upgradeEnd) > 0);
    const due = activeUpgrade && Number(b.upgradeEnd) <= now + BUILDING_FINISH_GRACE_MS;
    if (due) {
      const res = completeBuildingUpgrade(s, b);
      completed = res.changed;
      oldLevel = res.oldLevel;
      newLevel = res.newLevel;
    }
    if (activeUpgrade && !due) {
      // Countdown not finished yet: answer with the authoritative snapshot only
      // so the client never plays a false completion animation / level up.
      return [{ name: "SCBuildingInfoV2", obj: buildingInfoObj(s) }];
    }
    const changed = evaluateTasks(s);
    if (completed || changed.length) store.save();
    const out = [
      { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) },
      { name: "SCSpiritBuildingExpand", obj: { BuildingId: id, Items: [], DuJieItems: [] } }
    ];
    if (completed) {
      out.push({ name: "SCBuildingLevelUpV2", obj: { Id: id } });
      out.push({ name: "SCBuildingRefreshV2", obj: { Id: id, Reason: BUILDING_REFRESH_REASON_LEVELUP } });
      if (buildingNeedsDiscipleRefreshFrame(id)) {
        out.push({ name: "SCBuildingChangeApprenticeV2", obj: { BuildingIds: [id] } });
      }
    }
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    if (completed) {
      out.push({ name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } });
      pushBuildingCompletionSideEffects(s, out, id, oldLevel, newLevel);
      store.save();
    }
    return out;
  },

  CSBuildingClickReward: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.BuildingId) || 0;
    const b = s.buildings.find(function (x) { return Number(x.id) === id; });
    const scene = Number(body && body.Scene) || 0;
    if (!b) {
      return [{
        name: "SCBuildingClickReward",
        obj: { ClickCount: 0, Scene: scene, BuildingId: id, BuildingRewards: [] }
      }, { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) }];
    }
    const constRow = config.constant() || {};
    const minInterval = Math.max(0, Number(constRow.min_click_interval) || 1000);
    const maxDaily = Math.max(1, Number(constRow.max_click_daily_num) || 1000000);
    const maxTimes = Math.max(1, Number(constRow.max_click_times) || 20);
    const now = Date.now();
    const day = todayKey(now);
    if (b.clickDay !== day) {
      b.clickDay = day;
      b.clickDaily = 0;
    }
    const dailyLeft = Math.max(0, maxDaily - (Number(b.clickDaily) || 0));
    const throttled = minInterval > 0 && (Number(b.lastClickAt) || 0) > 0 && now - Number(b.lastClickAt) < minInterval;
    const clickCount = (throttled || dailyLeft <= 0)
      ? 0
      : Math.max(1, Math.min(maxTimes, Number(body && body.ClickCount) || 1, dailyLeft));
    let gain = 0;
    let taskChanges = [];
    if (clickCount > 0) {
      gain = 10 * clickCount;
      addItem(s, 3, gain);
      b.clickCount = (Number(b.clickCount) || 0) + clickCount;
      b.clickDaily = (Number(b.clickDaily) || 0) + clickCount;
      b.lastClickAt = now;
      taskChanges = evaluateTasks(s);
      store.save();
    }
    const out = [{
      name: "SCBuildingClickReward",
      obj: {
        ClickCount: clickCount,
        Scene: scene,
        BuildingId: id,
        BuildingRewards: clickCount > 0 ? [{ BuildingId: id, Items: [{ ItemId: 3, ItemNum: gain }] }] : []
      }
    }];
    if (clickCount > 0) out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    out.push({ name: "SCBuildingInfoV2", obj: buildingInfoObj(s) });
    const push = taskChangedPush(s, taskChanges);
    if (push) out.push(push);
    return out;
  },

  // ---- mine (矿洞): real grid + tools + daily free claims ----
  CSMineOpenReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const conf = mineConf();
    const mine = ensureMine(s);
    if (applyMineRecovery(s, now)) store.save();
    if (mine.freeDay !== todayKey(now)) {
      mine.freeDay = todayKey(now);
      mine.freeLeft = {};
      store.save();
    }
    const cd = mineCdInfo(s, now);
    const freeLeft = {};
    freeLeft[conf.tieGao] = Math.max(0, conf.freeDayLimit.tieGao - (Number(mine.freeLeft[conf.tieGao]) || 0));
    freeLeft[conf.dianZuan] = Math.max(0, conf.freeDayLimit.dianZuan - (Number(mine.freeLeft[conf.dianZuan]) || 0));
    freeLeft[conf.zhaDan] = Math.max(0, conf.freeDayLimit.zhaDan - (Number(mine.freeLeft[conf.zhaDan]) || 0));
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    return [{
      name: "SCMineOpenResp",
      obj: {
        CdLeft: cd.cdLeft,
        Cd: cd.cd,
        TieGaoMax: cd.tieGaoMax,
        // Wire depth is 1-based (first not-fully-cleared row); internal mine.depth is 0-based.
        Deep: (Number(mine.depth) || 0) + 1,
        DeepEnd: mine.depthEnd,
        Items: mineCells(s),
        ToolFreeLeftMap: freeLeft,
        NextFreeResetMs: midnight.getTime(),
        Molds: mine.molds
      }
    }];
  },

  CSMineDigReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const conf = mineConf();
    const mine = ensureMine(s);
    applyMineRecovery(s, now);
    // Client sends 1-based block coordinates (col 1..xMax, row 1..depthEnd).
    const cx = Number(body && body.X);
    const cy = Number(body && body.Y);
    const x = cx - 1;
    const y = cy - 1;
    const itemId = Number(body && body.ItemId) || 0;
    const power = itemId === conf.zhaDan ? 2 : (itemId === conf.dianZuan ? 2 : (itemId === conf.tieGao ? 1 : 0));
    const changed = [];
    const rewards = [];
    const owned = Number(s.items[String(itemId)]) || 0;
    const inBounds = Number.isFinite(cx) && Number.isFinite(cy) &&
      cx >= 1 && cx <= conf.xMax && cy >= 1 && cy <= mine.depthEnd;
    if (power > 0 && owned > 0 && inBounds) {
      const anchor = mine.blocks[mineBlockKey(x, y)];
      const targets = [];
      const seen = new Set();
      const addTarget = function (tx, ty) {
        if (tx < 1 || tx > conf.xMax || ty < 1 || ty > mine.depthEnd) return;
        const c = mine.blocks[mineBlockKey(tx - 1, ty - 1)];
        if (!c || seen.has(c)) return;
        if (Number(c.hp) > 0 || Number(c.oreType) > 0) {
          seen.add(c);
          targets.push(c);
        }
      };
      if (itemId === conf.zhaDan) {
        // Client: drill/bomb can only be cast on an empty (cleared) block.
        if (anchor && Number(anchor.slotType) === 1) {
          MINE_BOMB_OFFSETS.forEach(function (off) { addTarget(cx + off[0], cy + off[1]); });
        }
      } else if (itemId === conf.dianZuan) {
        // Client CalcAffectedBlockCoords: visible column ViewDeep..ViewDeep+6
        // plus the two neighbours beside the bottom row.
        if (anchor && Number(anchor.slotType) === 1) {
          // Client Deep is 1-based (server wire value = internal depth + 1).
          const clientDeep = (Number(mine.depth) || 0) + 1;
          const viewDeep = Math.max(1, clientDeep - MINE_VISIBLE_ROWS + 2);
          const startRow = Math.max(1, viewDeep - MINE_TOP_BUFFER_ROWS);
          const endRow = viewDeep + MINE_VISIBLE_ROWS - 1;
          for (let ty = startRow; ty <= endRow; ty++) addTarget(cx, ty);
          addTarget(cx - 1, endRow);
          addTarget(cx + 1, endRow);
        }
      } else {
        // Iron pick: only non-empty blocks (hp > 0) in the clicked cell.
        if (anchor && Number(anchor.hp) > 0) {
          seen.add(anchor);
          targets.push(anchor);
        }
      }
      // Never consume a tool when there is nothing diggable at the target
      // (out-of-bounds, empty cell or already-cleared ore room).
      if (targets.length > 0) {
        s.items[String(itemId)] = owned - 1;
        if (!s.items[String(itemId)]) delete s.items[String(itemId)];
        progressTrack.trackItemSpent(s, itemId, 1);
        targets.forEach(function (cell) {
          if (Number(cell.hp) > 0) {
            cell.hp = Math.max(0, Number(cell.hp) - power);
            if (cell.hp <= 0) cell.slotType = 1;
          }
          if (Number(cell.hp) <= 0 && cell.oreType) {
            cell.slotType = 1;
            mineDigRewards(s, cell, rewards);
          }
          cell.bright = 1;
          changed.push(mineCellObj(cell));
        });
        ensureMine(s);
        store.save();
      }
    }
    const cd = mineCdInfo(s, now);
    const out = [{
      name: "SCMineDigResp",
      obj: {
        CdLeft: cd.cdLeft,
        Cd: cd.cd,
        Deep: (Number(mine.depth) || 0) + 1,
        ChangedItems: changed,
        Rewards: rewards,
        NewMolds: []
      }
    }];
    if (rewards.length) out.push(itemListPush(s));
    return out;
  },

  CSMineGetItemReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const mine = ensureMine(s);
    // 1-based wire coordinates -> 0-based internal cell keys.
    const cx = Number(body && body.X);
    const cy = Number(body && body.Y);
    const x = cx - 1;
    const y = cy - 1;
    const cell = mine.blocks[mineBlockKey(x, y)];
    let rewards = [];
    if (cell && Number(cell.hp) <= 0 && cell.oreType) {
      const list = mineRewardFor(cell);
      if (list.length) {
        list.forEach(function (r) { addItem(s, r.ItemId, r.Count); });
        rewards = list;
        cell.oreType = 0;
        cell.boxId = 0;
        store.save();
      }
    }
    const itemObj = cell ? mineCellObj(cell) : {};
    if (!rewards.length) {
      return [{
        name: "SCMineGetItemResp",
        obj: {
          Item: itemObj,
          Reward: { X: Number.isFinite(cx) ? cx : 0, Y: Number.isFinite(cy) ? cy : 0, ItemId: 0, Count: 0 }
        }
      }];
    }
    // MineRewardStruct is a single item; emit one response frame per reward so
    // the client displays every item in a multi-item vein.
    const out = rewards.map(function (r) {
      return { name: "SCMineGetItemResp", obj: { Item: itemObj, Reward: r } };
    });
    out.push(itemListPush(s));
    return out;
  },

  CSMineCheckTieGaoReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    if (applyMineRecovery(s, now)) store.save();
    const cd = mineCdInfo(s, now);
    return [{ name: "SCMineCheckTieGaoResp", obj: { CdLeft: cd.cdLeft, Cd: cd.cd, TieGaoMax: cd.tieGaoMax } }];
  },

  CSMineFreeGetReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const conf = mineConf();
    const mine = ensureMine(s);
    if (mine.freeDay !== todayKey(now)) {
      mine.freeDay = todayKey(now);
      mine.freeLeft = {};
    }
    const itemId = Number(body && body.ItemId) || 0;
    const limit = itemId === conf.tieGao ? conf.freeDayLimit.tieGao
      : itemId === conf.dianZuan ? conf.freeDayLimit.dianZuan
        : itemId === conf.zhaDan ? conf.freeDayLimit.zhaDan : 0;
    const used = Number(mine.freeLeft[itemId]) || 0;
    let gain = 0;
    if (limit > 0 && used < limit) {
      gain = 1;
      mine.freeLeft[itemId] = used + 1;
      addItem(s, itemId, gain);
      store.save();
    }
    const out = [{
      name: "SCMineFreeGetResp",
      obj: { ItemId: itemId, GainNum: gain, DayLeftCount: Math.max(0, limit - (Number(mine.freeLeft[itemId]) || 0)) }
    }];
    if (gain > 0) out.push(itemListPush(s));
    return out;
  },

  // ---- fairies: starter fairy from persisted state ----
  CSFairyQuery: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCFairyQuery", obj: { Fairies: fairyListObj(s) } }];
  },

  // ---- mail ----
  CSMailListReq: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCMailListResp", obj: { RoleId: s.player.roleId, Mails: mailListObj(s) } }];
  },

  CSMail2TakeAttachReq: function (ctx, body) {
    const s = store.get();
    const one = !!(body && body.IsOneKey);
    const ids = ((body && body.OpMailIds) || []).map(Number);
    const taken = [];
    (s.mails || []).forEach(function (m) {
      if (m.attachStatus) return;
      if (!one && (!ids.length || ids.indexOf(m.mailUid) < 0)) return;
      const att = m.attachments || {};
      Object.keys(att).forEach(function (k) { addItem(s, k, Number(att[k]) || 0); });
      m.attachStatus = 1;
      // Keep Attachments so the mail still shows what it paid out (the claimed
      // state is AttachStatus); clearing it made every mail look empty.
      taken.push(m.mailUid);
    });
    store.save();
    return [
      {
        name: "SCMail2OperateResp",
        obj: {
          IsOneKey: one,
          Mail2Type: Number(body && body.Mail2Type) || 0,
          OpRespMailIds: taken,
          QueryMailIds: [],
          QueryMails: mailListObj(s)
        }
      },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } },
      { name: "SCMailNxNotify", obj: mailNxNotifyObj(s) }
    ];
  },

  // ---- mail channel API (used by the current mail panel) ----
  CSMailNxQueryChannel: function (ctx, body) {
    const s = store.get();
    return [{
      name: "SCMailNxResp",
      obj: mailNxResp(s, Number(body && body.MailChannel) || 1)
    }];
  },

  CSMailNxQueryMailReq: function (ctx, body) {
    const s = store.get();
    const channel = Number(body && body.MailChannel) || 1;
    const wanted = ((body && body.QueryMailIds) || []).map(Number);
    const resp = mailNxResp(s, channel);
    if (wanted.length) {
      resp.MailIds = resp.MailIds.filter(function (id) { return wanted.indexOf(id) >= 0; });
      const filtered = {};
      resp.MailIds.forEach(function (id) {
        if (resp.Mails[String(id)]) filtered[String(id)] = resp.Mails[String(id)];
      });
      resp.Mails = filtered;
      resp.NotReadMailIds = (resp.NotReadMailIds || []).filter(function (id) { return wanted.indexOf(id) >= 0; });
      resp.NotTakenMailIds = (resp.NotTakenMailIds || []).filter(function (id) { return wanted.indexOf(id) >= 0; });
      const favs = resp.MailIds.filter(function (id) {
        const m = (s.mails || []).find(function (x) { return Number(x.mailUid) === Number(id); });
        return m && m.favorite;
      });
      resp.FavoriteMailCount = favs.length;
      resp.FavoriteMailIds = favs;
    }
    return [{ name: "SCMailNxResp", obj: resp }];
  },

  CSMailNxChangeStatus: function (ctx, body) {
    const s = store.get();
    const channel = Number(body && body.MailChannel) || 1;
    const change = Number(body && body.MailNxChange) || 0;
    const one = !!(body && body.IsOneKey);
    const ids = ((body && body.OpMailIds) || []).map(Number);
    const rewards = [];
    const changed = [];
    mailsForChannel(s, channel).forEach(function (m) {
      if (!one && (!ids.length || ids.indexOf(m.mailUid) < 0)) return;
      changed.push(m.mailUid);
      if (change === 1) {
        m.readStatus = 1;
      } else if (change === 2 || change === 4) {
        m.readStatus = 1;
        if (!m.attachStatus) {
          const att = m.attachments || {};
          Object.keys(att).forEach(function (k) {
            const n = Number(att[k]) || 0;
            addItem(s, k, n);
            rewards.push({ ItemId: Number(k), ItemNum: n });
          });
          m.attachStatus = 1;
          m.attachments = {};
        }
        if (change === 4) m.delStatus = 1;
      } else if (change === 3) {
        m.delStatus = 1;
      }
    });
    store.save();
    const simple = {};
    changed.forEach(function (uid) {
      const m = (s.mails || []).find(function (x) { return Number(x.mailUid) === Number(uid); });
      if (!m) return;
      simple[String(m.mailUid)] = {
        ReadStatus: Number(m.readStatus) || 0,
        AttachStatus: Number(m.attachStatus) || 0,
        DelStatus: Number(m.delStatus) || 0,
        IsFavorite: !!m.favorite
      };
    });
    const resp = mailNxResp(s, channel, {
      RewardItems: rewards,
      MailNxSimpleInfo: simple
    });
    // V2 names the returned mail map QueryMails (the older message used Mails).
    resp.QueryMails = resp.Mails;
    delete resp.Mails;
    const out = [{ name: "SCMailNxChangeRespV2", obj: resp }];
    if (rewards.length) {
      out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    }
    out.push({ name: "SCMailNxNotify", obj: mailNxNotifyObj(s) });
    return out;
  },

  CSMailNxChangeFavorite: function (ctx, body) {
    const s = store.get();
    const ids = ((body && body.MailUids) || []).map(Number);
    const fav = !!(body && body.IsFavorite);
    (s.mails || []).forEach(function (m) {
      if (ids.indexOf(m.mailUid) >= 0) m.favorite = fav;
    });
    store.save();
    const map = {};
    (s.mails || []).forEach(function (m) {
      if (ids.indexOf(m.mailUid) >= 0) {
        map[String(m.mailUid)] = { ReadStatus: m.readStatus || 0, AttachStatus: m.attachStatus || 0, DelStatus: m.delStatus || 0, IsFavorite: !!m.favorite };
      }
    });
    return [{ name: "SCMailNxChangeFavorite", obj: { MailNxSimpleInfo: map } }];
  },

  CSMailNxQueryFavorites: function (ctx, body) {
    const s = store.get();
    const favs = (s.mails || []).filter(function (m) { return m.favorite && !m.delStatus; });
    const mails = {};
    favs.forEach(function (m) { mails[String(m.mailUid)] = mailNxObj(m); });
    return [{
      name: "SCMailNxFavoritesResp",
      obj: { MailIds: favs.map(function (m) { return m.mailUid; }), Mails: mails }
    }];
  },

  // ---- fangshi (坊市) shop ----
  CSShopBuyItemReq: function (ctx, body) {
    const s = store.get();
    const f = config.fangshi();
    const wareId = Number(body && body.ShopItemId) || 0;
    const rawWant = Number(body && body.BuyCount);
    const ware = f.wareById.get(wareId);
    const shop = ware ? f.shopById.get(ware.shop_id) : null;
    if (!ware || !shop || !Number.isFinite(rawWant) || rawWant <= 0) {
      return [{ name: "SCShopBuyItemResp", obj: { ShopItemId: wareId, BuyCount: 0, Items: [] } }];
    }
    const want = Math.min(99, Math.floor(rawWant));
    const bought = s.shopBought[ware.shop_id] || (s.shopBought[ware.shop_id] = {});
    const already = Number(bought[ware.id]) || 0;
    const limit = Number(ware.purchase_num) || 0;
    const count = limit > 0 ? Math.max(0, Math.min(want, limit - already)) : want;
    const price = (Number(ware.discount_price) || Number(ware.price) || 0) * count;
    const currency = String(ware.money);
    if (count <= 0 || (Number(s.items[currency]) || 0) < price) {
      return [{
        name: "SCShopBuyItemResp",
        obj: { ShopItemId: wareId, BuyCount: 0, Items: [], Info: shopInfoObj(s, shop) }
      }];
    }
    const beforeVipEnd = vip.vipEndTimeSec(s);
    const beforeVipExpItem = Number(s.items["40"]) || 0;
    s.items[currency] = Number(s.items[currency]) - price;
    progressTrack.trackItemSpent(s, currency, price);
    const gain = (Number(ware.num) || 1) * count;
    addItem(s, ware.item, gain);
    bought[ware.id] = already + count;
    store.save();
    const itemCfg = itemConfigById(ware.item);
    const autoType = Number(itemCfg && itemCfg.auto_type) || 0;
    let respItems = [{ ItemId: ware.item, ItemNum: gain }];
    if (autoType === 10001) {
      let expPer = 0;
      (Array.isArray(itemCfg.auto_id) ? itemCfg.auto_id : []).forEach(function (p) {
        if (Array.isArray(p) && Number(p[0]) === 1) expPer += Number(p[1]) || 0;
      });
      if (expPer > 0) respItems = [{ ItemId: 40, ItemNum: expPer * gain }];
    }
    const out = [
      {
        name: "SCShopBuyItemResp",
        obj: {
          ShopItemId: wareId,
          BuyCount: count,
          Items: respItems,
          Info: shopInfoObj(s, shop)
        }
      },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    if (vip.vipEndTimeSec(s) !== beforeVipEnd || (Number(s.items["40"]) || 0) !== beforeVipExpItem) {
      out.push({ name: "SCRoleInfoUpdate", obj: { Role: roleInfo(s.player, s) } });
    }
    return out;
  },

  CSShopRefreshReq: function (ctx, body) {
    const s = store.get();
    const f = config.fangshi();
    const shopId = Number(body && body.ShopId) || 0;
    const shop = f.shopById.get(shopId);
    if (shop) {
      if (!s.shopRefreshDay || typeof s.shopRefreshDay !== "object") s.shopRefreshDay = {};
      const today = todayKey(Date.now());
      if (s.shopRefreshDay[shopId] !== today) {
        s.shopRefreshDay[shopId] = today;
        s.shopRefreshDayCount = s.shopRefreshDayCount || {};
        s.shopRefreshDayCount[shopId] = 0;
      }
      const usedToday = Number(s.shopRefreshDayCount && s.shopRefreshDayCount[shopId]) || 0;
      // Refreshing must not be a free infinite way to reset purchase limits:
      // cap manual refreshes at 3 per shop per day and never wipe bought counts.
      if (usedToday >= 3) {
        return [{
          name: "SCShopRefreshResp",
          obj: { ShopId: shopId, Info: shopInfoObj(s, shop) }
        }];
      }
      s.shopRefreshDayCount = s.shopRefreshDayCount || {};
      s.shopRefreshDayCount[shopId] = usedToday + 1;
      s.shopRefresh[shopId] = (Number(s.shopRefresh[shopId]) || 0) + 1;
      store.save();
      return [{
        name: "SCShopRefreshResp",
        obj: { ShopId: shopId, Info: shopInfoObj(s, shop) }
      }];
    }
    return [{ name: "SCShopRefreshResp", obj: { ShopId: shopId } }];
  },

  // ---- fairy growth ----
  CSFairyPreview: function (ctx, body) {
    const s = store.get();
    const cfgId = Number(body && body.CfgId) || 0;
    const f = (s.fairies || []).find(function (x) { return Number(x.cfgId) === cfgId; });
    const cfgRow = f ? (fairyCfgById(cfgId) || {}) : null;
    let combat = 0;
    if (f) {
      // Per-fairy combat (not the global account combat): level/star/color plus
      // equipped gear contribution, so different CfgIds preview differently.
      const gearCombat = (s.gears || []).filter(function (g) {
        return Number(g.fairyCfgId) === cfgId;
      }).reduce(function (sum, g) { return sum + (Number(gearAttrsFor(g).combat) || 0); }, 0);
      combat = Math.round((Number(f.level) || 1) * 150 + (Number(f.star) || 0) * 40 +
        (Number(cfgRow.color) || 1) * 50 + gearCombat);
    }
    return [{
      name: "SCFairyPreview",
      obj: {
        CfgId: cfgId,
        Combat: combat,
        CpDetails: f ? { "1": combat } : {}
      }
    }];
  },

  CSFairyLevelUp: function (ctx, body) {
    const s = store.get();
    const cfg = Number(body && body.CfgId) || 0;
    const wantAdd = Math.max(1, Math.min(100, Number(body && body.AddLv) || 1));
    const f = (s.fairies || []).find(function (x) { return Number(x.cfgId) === cfg; });
    if (f) {
      const cfgRow = fairyCfgById(cfg) || {};
      const levelRows = (config.table("character_tbfairylevel") || []).filter(function (r) {
        return Number(r.group_id) === Number(cfgRow.level_group);
      });
      const tableMax = levelRows.reduce(function (m, r) { return Math.max(m, Number(r.lv) || 0); }, 0);
      const maxLv = Math.max(1, Number(cfgRow.max_level) || tableMax || 165);
      // The server does not model the role-realm ladder, so treat main-hall
      // progress as the role's effective realm (floor 3 so the opening tiers
      // remain playable) and honour each level row's realm/unlock_condition.
      const progressRealm = Math.max(Number(s.player.realm) || 1, buildingLevel(s, 1001) || 1, 3);
      const gateOk = function (row) {
        if (!row) return true;
        if (Number(row.realm) > progressRealm) return false;
        const unlockId = Number(row.unlock_condition) || 0;
        if (unlockId > 0) {
          const u = config.systemUnlock(unlockId);
          if (u) {
            const reqs = Array.isArray(u.unlock_require) ? u.unlock_require : [];
            const params = Array.isArray(u.unlock_require_param) ? u.unlock_require_param : [];
            for (let i = 0; i < reqs.length; i++) {
              if (Number(reqs[i]) === 8 && Number(params[i]) > progressRealm) return false;
            }
          }
        }
        return true;
      };
      let lv = Number(f.level) || 1;
      let gained = 0;
      while (gained < wantAdd && lv < maxLv) {
        const row = levelRows.find(function (r) { return Number(r.lv) === lv; });
        if (row && !gateOk(row)) break;
        const cost = row ? config.pairsToItems(row.cost) : [{ ItemId: 80001, ItemNum: 100 * lv }];
        const afford = cost.every(function (it) {
          return (Number(s.items[String(it.ItemId)]) || 0) >= Number(it.ItemNum);
        });
        if (!afford) break;
        cost.forEach(function (it) {
          const key = String(it.ItemId);
          const left = (Number(s.items[key]) || 0) - Number(it.ItemNum);
          if (left > 0) s.items[key] = left; else delete s.items[key];
          progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
        });
        lv += 1;
        gained += 1;
      }
      if (gained > 0) {
        f.level = Math.min(maxLv, lv);
        store.save();
      }
    }
    const changed = evaluateTasks(s);
    if (changed.length) store.save();
    const out = [
      { name: "SCFairyLevelUp", obj: {} },
      { name: "SCFairyQuery", obj: { Fairies: fairyListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } },
      { name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  // ---- fairy gear / equipment ----
  CSFairyGearListReq: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCFairyGearListResp", obj: { Gears: gearListObj(s) } }];
  },

  CSGearStructListReq: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCGearStructListResp", obj: { GearList: gear3ListObj(s) } }];
  },

  CSFairyPutOnGear: function (ctx, body) {
    const s = store.get();
    const fairyCfg = Number(body && body.FairyCfgId) || 0;
    const uid = Number(body && body.GearUid) || 0;
    const g = (s.gears || []).find(function (x) { return x.uid === uid; });
    const fairy = (s.fairies || []).find(function (x) { return Number(x.cfgId) === fairyCfg; });
    if (g && fairy) {
      const alreadyOnThis = Number(g.fairyCfgId) === fairyCfg;
      if (!alreadyOnThis) {
        const gcfg = gearCfgById(g.cfgId);
        const slot = gcfg ? Number(gcfg.type) || 0 : 0;
        // One gear per slot per fairy: replace an existing item in the same slot.
        if (slot > 0) {
          (s.gears || []).forEach(function (other) {
            if (other === g || Number(other.fairyCfgId) !== fairyCfg) return;
            const ocfg = gearCfgById(other.cfgId);
            if (ocfg && Number(ocfg.type) === slot) other.fairyCfgId = 0;
          });
        }
        g.fairyCfgId = fairyCfg;
        store.save();
      }
    }
    return [
      { name: "SCFairyPutOnGear", obj: {} },
      { name: "SCFairyGearListResp", obj: { Gears: gearListObj(s) } },
      { name: "SCGearStructListResp", obj: { GearList: gear3ListObj(s) } },
      { name: "SCFairyQuery", obj: { Fairies: fairyListObj(s) } },
      { name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } }
    ];
  },

  CSFairyTakeOffGear: function (ctx, body) {
    const s = store.get();
    const uid = Number(body && body.GearUid) || 0;
    const g = (s.gears || []).find(function (x) { return x.uid === uid; });
    if (g && Number(g.fairyCfgId) !== 0) {
      g.fairyCfgId = 0;
      store.save();
    }
    return [
      { name: "SCFairyTakeOffGear", obj: {} },
      { name: "SCFairyGearListResp", obj: { Gears: gearListObj(s) } },
      { name: "SCGearStructListResp", obj: { GearList: gear3ListObj(s) } },
      { name: "SCFairyQuery", obj: { Fairies: fairyListObj(s) } },
      { name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } }
    ];
  },

  CSFairyGearEnhReq: function (ctx, body) {
    const s = store.get();
    const uid = Number(body && body.GearUid) || 0;
    const add = Math.max(1, Math.min(100, Number(body && body.AddLv) || 1));
    const g = (s.gears || []).find(function (x) { return x.uid === uid; });
    if (g) {
      const cfg = gearCfgById(g.cfgId);
      const enhRows = cfg ? gearEnhRows(cfg.enhanceGroup) : [];
      const maxLevel = enhRows.length ? Math.max.apply(null, enhRows.map(function (r) { return Number(r.level) || 0; })) : 0;
      let added = 0;
      let curLv = gearLevel(g);
      while (added < add && curLv < maxLevel) {
        const row = gearEnhRow(cfg.enhanceGroup, curLv);
        if (!row) break;
        const cost = config.pairsToItems(row.cost || []);
        if (!cost.length) break;
        const afford = cost.every(function (it) {
          return (Number(s.items[String(it.ItemId)]) || 0) >= Number(it.ItemNum);
        });
        if (!afford) break;
        cost.forEach(function (it) {
          const key = String(it.ItemId);
          const left = (Number(s.items[key]) || 0) - Number(it.ItemNum);
          if (left > 0) s.items[key] = left; else delete s.items[key];
          progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
        });
        curLv += 1;
        g.level = curLv;
        added += 1;
      }
      if (added > 0) {
        evaluateTasks(s);
        store.save();
      }
    }
    const obj = g ? { Gear: gearObj(g) } : {};
    return [
      { name: "SCFairyGearEnhResp", obj: obj },
      { name: "SCFairyGearListResp", obj: { Gears: gearListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } },
      { name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } }
    ];
  },

  CSFairyGearForgeReq: function (ctx, body) {
    const s = store.get();
    const uid = Number(body && body.GearUid) || 0;
    const g = (s.gears || []).find(function (x) { return x.uid === uid; });
    if (g) {
      const cfg = gearCfgById(g.cfgId);
      const group = cfg ? Number(cfg.forgeGroup) || 0 : 0;
      // 锻造 requires a configured forge group (is_craft / forgeGroup rows).
      if (group > 0) {
        const curStar = Number(g.star) || 0;
        const curStage = Number(g.stage) || 0;
        const cur = gearForgeRow(group, curStar, curStage);
        const next = gearForgeRow(group, curStar, curStage + 1) || gearForgeRow(group, curStar + 1, 0);
        if (cur && next) {
          const cost = config.pairsToItems(cur.cost || []);
          const afford = cost.every(function (it) {
            return (Number(s.items[String(it.ItemId)]) || 0) >= Number(it.ItemNum);
          });
          if (afford && cost.length) {
            cost.forEach(function (it) {
              const key = String(it.ItemId);
              const left = (Number(s.items[key]) || 0) - Number(it.ItemNum);
              if (left > 0) s.items[key] = left; else delete s.items[key];
              progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
            });
            g.star = Number(next.star) || 0;
            g.stage = Number(next.stage) || 0;
            store.save();
          }
        }
      }
    }
    const obj = g ? { Gear: gearObj(g) } : {};
    return [
      { name: "SCFairyGearForgeResp", obj: obj },
      { name: "SCFairyGearListResp", obj: { Gears: gearListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  // ---- artifacts ----
  CSArtifactInit: function (ctx, body) {
    const s = store.get();
    const cfgId = Number(body && body.CfgId) || 0;
    const cfgRow = (config.table("new_artifact_tbnewartifact") || []).find(function (r) { return Number(r.id) === cfgId; }) || null;
    if (cfgRow && !(s.artifacts || []).some(function (a) { return a.cfgId === cfgId; })) {
      const debrisId = Number(cfgRow.debris_id) || 0;
      const need = Number(cfgRow.debris_num) || 0;
      if (debrisId > 0 && need > 0 && (Number(s.items[String(debrisId)]) || 0) >= need) {
        s.items[String(debrisId)] = Number(s.items[String(debrisId)]) - need;
        if (!s.items[String(debrisId)]) delete s.items[String(debrisId)];
        progressTrack.trackItemSpent(s, debrisId, need);
        if (!Array.isArray(s.artifacts)) s.artifacts = [];
        s.artifacts.push({ cfgId: cfgId, star: 1, starStage: 0 });
        evaluateTasks(s);
        store.save();
      }
    }
    return [
      { name: "SCArtifactInit", obj: {} },
      { name: "SCArtifactQuery", obj: { Artifacts: artifactListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSArtifactStarUpReq: function (ctx, body) {
    const s = store.get();
    const cfgId = Number(body && body.CfgId) || 0;
    const a = (s.artifacts || []).find(function (x) { return x.cfgId === cfgId; });
    const cfgRow = (config.table("new_artifact_tbnewartifact") || []).find(function (r) { return Number(r.id) === cfgId; }) || null;
    if (a && cfgRow) {
      const cur = artifactStarRow(cfgId, Number(a.star) || 1, Number(a.starStage) || 0);
      const rows = artifactStarRows(cfgId);
      const next = cur
        ? (artifactStarRow(cfgId, cur.star, Number(cur.stage) + 1) || artifactStarRow(cfgId, Number(cur.star) + 1, 0))
        : null;
      if (cur && next) {
        const debrisId = Number(cfgRow.debris_id) || 0;
        const need = Math.max(0, Number(cur.star_cost) || 0);
        if (debrisId > 0 && need > 0 && (Number(s.items[String(debrisId)]) || 0) >= need) {
          s.items[String(debrisId)] = Number(s.items[String(debrisId)]) - need;
          if (!s.items[String(debrisId)]) delete s.items[String(debrisId)];
          progressTrack.trackItemSpent(s, debrisId, need);
          a.star = Number(next.star) || 0;
          a.starStage = Number(next.stage) || 0;
          evaluateTasks(s);
          store.save();
        }
      }
    }
    return [
      { name: "SCArtifactStarUpResp", obj: { CfgId: cfgId } },
      { name: "SCArtifactQuery", obj: { Artifacts: artifactListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  // ---- gacha: real fairy draws using character_tbfairy ----
  CSFairyLotteryV3: function (ctx, body) {
    const s = store.get();
    const cnt = Math.max(1, Math.min(10, Number(body && body.LotteryCnt) || 1));
    const cost = 100 * cnt;
    if ((Number(s.items["2"]) || 0) < cost) {
      return [{ name: "SCFairyLotteryV3", obj: { Items: [] } }];
    }
    s.items["2"] = Number(s.items["2"]) - cost;
    progressTrack.trackItemSpent(s, 2, cost);
    const pool = (config.table("character_tbfairy") || []).filter(function (r) {
      return Number(r.color) <= 3;
    });
    const rewards = [];
    for (let i = 0; i < cnt; i++) {
      if (!pool.length) break;
      const row = pool[Math.floor(Math.random() * pool.length)];
      const fid = Number(row.id);
      const owned = (s.fairies || []).some(function (f) { return Number(f.cfgId) === fid; });
      if (owned && Number(row.debris_id) > 0) {
        const dId = Number(row.debris_id), dNum = Number(row.debris_num) || 10;
        addItem(s, dId, dNum);
        rewards.push({ ItemId: dId, ItemNum: dNum });
      } else {
        addFairyFromConfig(s, fid, 1);
        rewards.push({ ItemId: fid, ItemNum: 1 });
      }
    }
    bumpCounter(s, "draws", cnt);
    s.fairyLotterySum = (s.fairyLotterySum || 0) + cnt;
    const changed = evaluateTasks(s);
    store.save();
    const out = [
      { name: "SCFairyLotteryV3", obj: { Items: rewards } },
      { name: "SCFairyQuery", obj: { Fairies: fairyListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSFairyLotteryV2: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const cnt = Math.max(1, Math.min(100, Math.floor(Number(body && body.LotteryCnt) || 1)));
    const reqGroupId = Number(body && body.LotteryGroupId) || 1;
    // Unknown lottery groups fall back to group 1 (configured pool).
    const groupId = (reqGroupId === 1 || reqGroupId === 2) ? reqGroupId : 1;
    const poolRows = config.table("godlottery_tbpool") || [];
    const poolRow = poolRows.find(function (r) { return Number(r.id) === 1; }) || poolRows[0] || null;
    const st = fairyFreeState(s, now);
    const wantsFree = !!(body && body.isFreeLottery);
    const isFree = wantsFree && cnt === 1 && st.canFree;
    // Asking for the free draw after it was already used today is rejected
    // instead of silently falling through to a paid draw.
    const costs = isFree ? [] : (wantsFree ? null : fairyLotteryCostPairs(poolRow, cnt));
    const failResp = function () {
      const freeNow = fairyLotteryFreeInfo(s, now);
      return [{
        name: "SCFairyLotteryV2",
        obj: {
          LotteryCnt: 0,
          LotteryInfo: fairyLotteryWindow(now),
          RewardIds: [],
          DrawResults: [],
          SumCnt: Number(s.fairyLotterySum) || 0,
          GuaranteeCnt: 0,
          LvFirstGuaranteeTook: 0,
          PoolLv: 1,
          LotteryGroupId: groupId,
          NextFreeLotteryTime: freeNow.CanFreeLottery ? 0 : freeNow.NextFreeTime,
          ChestInfo: fairyLotteryChestInfo(s),
          FreeInfo: freeNow
        }
      }];
    };
    if (!costs) return failResp();
    for (let i = 0; i < costs.length; i++) {
      if ((Number(s.items[String(costs[i].ItemId)]) || 0) < costs[i].ItemNum) return failResp();
    }
    costs.forEach(function (it) {
      s.items[String(it.ItemId)] = (Number(s.items[String(it.ItemId)]) || 0) - it.ItemNum;
      if (s.items[String(it.ItemId)] <= 0) delete s.items[String(it.ItemId)];
      progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
    });
    if (isFree) s.fairyFree.used = (Number(s.fairyFree.used) || 0) + 1;
    if (!Array.isArray(s.fairies)) s.fairies = [];
    const pool = (config.table("character_tbfairy") || []).filter(function (r) {
      return Number(r.color) <= 3;
    });
    const fallback = (config.table("character_tbfairy") || []).filter(function (r) { return Number(r.id) > 0; });
    const src = pool.length ? pool : fallback;
    const rewardIds = [];
    const drawResults = [];
    for (let i = 0; i < cnt; i++) {
      if (!src.length) break;
      const wanted = [];
      for (let tries = 0; tries < 8; tries++) {
        const row = src[Math.floor(Math.random() * src.length)];
        const fid = Number(row.id);
        const owned = s.fairies.some(function (f) { return Number(f.cfgId) === fid; });
        if (!owned) { wanted.push(fid); break; }
        if (tries === 7) {
          if (Number(row.debris_id) > 0) {
            const dId = Number(row.debris_id), dNum = Number(row.debris_num) || 10;
            addItem(s, dId, dNum);
            wanted.push(dId);
          } else {
            wanted.push(fid);
          }
        }
      }
      for (const rid of wanted) {
        const row = fairyCfgById(rid);
        if (row) {
          const owned = s.fairies.some(function (f) { return Number(f.cfgId) === Number(rid); });
          if (!owned) addFairyFromConfig(s, rid, 1);
          else if (Number(row.debris_id) > 0) addItem(s, Number(row.debris_id), Number(row.debris_num) || 10);
        }
        rewardIds.push(rid);
      }
      drawResults.push({ RewardIds: wanted });
    }
    s.fairyLotterySum = (Number(s.fairyLotterySum) || 0) + cnt;
    bumpCounter(s, "draws", cnt);
    const changed = evaluateTasks(s);
    store.save();
    const freeNow = fairyLotteryFreeInfo(s, now);
    const out = [
      {
        name: "SCFairyLotteryV2",
        obj: {
          LotteryCnt: cnt,
          LotteryInfo: fairyLotteryWindow(now),
          LotteryGroupId: groupId,
          RewardIds: rewardIds,
          DrawResults: drawResults,
          SumCnt: s.fairyLotterySum,
          GuaranteeCnt: 0,
          LvFirstGuaranteeTook: 0,
          PoolLv: 1,
          NextFreeLotteryTime: freeNow.CanFreeLottery ? 0 : freeNow.NextFreeTime,
          ChestInfo: fairyLotteryChestInfo(s),
          FreeInfo: freeNow
        }
      },
      { name: "SCFairyQuery", obj: { Fairies: fairyListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSFairyStarUp: function (ctx, body) {
    const s = store.get();
    const cfgId = Number(body && body.CfgId) || 0;
    const f = (s.fairies || []).find(function (x) { return Number(x.cfgId) === cfgId; });
    const row = cfgId > 0 ? fairyCfgById(cfgId) : null;
    const empty = [{ name: "SCFairyStarUp", obj: {} }];
    if (!f || !row) return empty;
    const rows = (config.table("character_tbfairystar") || []).filter(function (r) {
      return Number(r.group_id) === Number(row.star_group);
    });
    const star = Math.max(0, Number(f.star) || 0);
    const stage = Math.max(0, Math.min(4, Number(f.starStage) || 0));
    const cur = rows.find(function (r) { return Number(r.star_num) === star && Number(r.star_stage) === stage; });
    const nextStar = stage >= 4 ? star + 1 : star;
    const nextStage = stage >= 4 ? 0 : stage + 1;
    const nextRow = rows.find(function (r) { return Number(r.star_num) === nextStar && Number(r.star_stage) === nextStage; });
    if (!cur || !nextRow) return empty;
    const debrisId = Number(row.debris_id) || 0;
    const cost = Math.max(1, Number(cur.cost) || 1);
    if (!(debrisId > 0) || (Number(s.items[String(debrisId)]) || 0) < cost) {
      return empty.concat([{ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }]);
    }
    s.items[String(debrisId)] = (Number(s.items[String(debrisId)]) || 0) - cost;
    if (s.items[String(debrisId)] <= 0) delete s.items[String(debrisId)];
    progressTrack.trackItemSpent(s, debrisId, cost);
    f.star = nextStar;
    f.starStage = nextStage;
    const changed = evaluateTasks(s);
    store.save();
    const out = [
      { name: "SCFairyStarUp", obj: {} },
      { name: "SCFairyQuery", obj: { Fairies: fairyListObj(s) } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  // ---- role identity ----
  CSChangeRoleNameReq: function (ctx, body) {
    const s = store.get();
    const name = String((body && body.NewName) || "").trim();
    // 1..16 chars, Chinese/letters/digits only, no whitespace/control chars.
    let ok = !!name && name.length >= 1 && name.length <= 16 && /^[\u4e00-\u9fa5A-Za-z0-9]+$/.test(name);
    if (ok && name !== s.player.name) {
      // Names must stay unique across all local saves.
      const keys = store.listSaveKeys();
      for (let i = 0; i < keys.length; i++) {
        const st = store.peekSave(keys[i]);
        if (!st || !st.player) continue;
        if (Number(st.player.roleId) === Number(s.player.roleId)) continue;
        if (String(st.player.name) === name) { ok = false; break; }
      }
    }
    if (ok && name !== s.player.name) {
      s.player.name = name;
      store.save();
    }
    // A failed rename must not push an update frame.
    if (!ok) return [{ name: "SCChangeRoleNameResp", obj: { ErrCode: 1 } }];
    return [
      { name: "SCChangeRoleNameResp", obj: { ErrCode: 0 } },
      { name: "SCRoleInfoUpdate", obj: { Role: roleInfo(s.player, s) } }
    ];
  },

  CSRoleSetSexReq: function (ctx, body) {
    const s = store.get();
    const raw = Number(body && body.Sex);
    // ESex: 0=Female, 1=Male; anything else is normalised to 1.
    s.player.sex = raw === 0 ? 0 : 1;
    store.save();
    return [
      { name: "SCRoleSetSexResp", obj: { RoleId: s.player.roleId, Sex: s.player.sex } },
      { name: "SCRoleInfoUpdate", obj: { Role: roleInfo(s.player, s) } }
    ];
  },

  CSUseItemBatchReq: function (ctx, body) {
    const s = store.get();
    const list = Array.isArray(body && body.Items) ? body.Items : [];
    const rewards = [];
    const beforeSnap = buildQueue.queueStateSnapshot(s, config, Date.now());
    const beforeVipEnd = vip.vipEndTimeSec(s);
    const beforeVipExp = Number(s.items["40"]) || 0;
    const beforeBuildings = buildingSnapshotMap(s);
    let privilegeChanged = false;
    let used = false;
    list.forEach(function (it) {
      const itemId = Number(it && it.ItemId) || 0;
      const count = Number(it && it.Count);
      const res = applyItemUse(s, itemId, count, it && it.SelectItems, Date.now());
      if (!res.ok) return;
      used = true;
      if (res.privilegeChanged) privilegeChanged = true;
      res.rewards.forEach(function (r) {
        const hit = rewards.find(function (x) { return Number(x.ItemId) === Number(r.ItemId); });
        if (hit) hit.ItemNum += Number(r.ItemNum) || 0;
        else rewards.push({ ItemId: Number(r.ItemId), ItemNum: Number(r.ItemNum) || 0 });
      });
    });
    let batchTaskChanged = [];
    let completedBuildings = [];
    if (used) {
      completedBuildings = settleExpiredBuildings(s, Date.now());
      batchTaskChanged = evaluateTasks(s);
      store.save();
    }
    const out = [
      { name: "SCUseItemBatchResp", obj: { RewardItems: rewards } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    const afterSnap = buildQueue.queueStateSnapshot(s, config, Date.now());
    const queueChanged = afterSnap.count !== beforeSnap.count;
    const queuePrivilegeChanged = queueChanged || afterSnap.sig !== beforeSnap.sig;
    if (privilegeChanged || queuePrivilegeChanged) {
      out.push({ name: "SCPrivilegeCardInfoNotify", obj: social.privilegeNotify(s, "") });
    }
    if (vip.vipEndTimeSec(s) !== beforeVipEnd || (Number(s.items["40"]) || 0) !== beforeVipExp) {
      out.push({ name: "SCRoleInfoUpdate", obj: { Role: roleInfo(s.player, s) } });
    }
    if (queuePrivilegeChanged) {
      out.push({ name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } });
    }
    buildingChangeFrames(s, beforeBuildings, completedBuildings, true).forEach(function (f) { out.push(f); });
    const batchTaskPush = taskChangedPush(s, batchTaskChanged);
    if (batchTaskPush) out.push(batchTaskPush);
    return out;
  },

  // ---- guild (single-player: one guild, player is president) ----
  CSPlayerSelfGuildInfosReq: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCPlayerSelfGuildInfosResp", obj: selfGuildInfoObj(s) }];
  },

  CSCreateGuildReq: function (ctx, body) {
    const s = store.get();
    syncPlayerGuild(s);
    if (s.guild) return [{ name: "SCCreateGuildResp", obj: { Result: 1, NewGuildId: s.guild.id } }];
    const name = String((body && body.GuildName) || "").trim();
    const constRow = config.guildConstant() || {};
    const wordLimit = Math.max(1, Number(constRow.name_word_limit) || 6);
    if (!name || name.length < 2 || name.length > wordLimit || !/^[\u4e00-\u9fa5A-Za-z0-9]+$/.test(name)) {
      return [{ name: "SCCreateGuildResp", obj: { Result: 2, NewGuildId: 0 } }];
    }
    if (allGuilds().some(function (x) { return String(x.name) === name; })) {
      return [{ name: "SCCreateGuildResp", obj: { Result: 3, NewGuildId: 0 } }];
    }
    const cost = config.pairsToItems(constRow.create_guild_cost || []);
    const canAfford = cost.every(function (it) {
      return (Number(s.items[String(it.ItemId)]) || 0) >= Number(it.ItemNum);
    });
    if (cost.length && !canAfford) {
      // create_guild_cost (1000 灵玉) must be paid in full; insufficient funds reject.
      return [{
        name: "SCCreateGuildResp",
        obj: { Result: 4, NewGuildId: 0 },
        // Surface current items so the client can refresh its currency display.
      }, itemListPush(s)];
    }
    cost.forEach(function (it) {
      const key = String(it.ItemId);
      const left = (Number(s.items[key]) || 0) - Number(it.ItemNum);
      if (left > 0) s.items[key] = left; else delete s.items[key];
      progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
    });
    const g = ensureGuild(s, name);
    g.notice = String((body && body.OuterNotice) || "").trim() || g.notice;
    g.flag = Number(body && body.FlagId) || 1;
    g.flagColor = Number(body && body.FlagColor) || 0;
    g.needApprove = !!(body && body.NeedApprove);
    const sname = String((body && body.GuildSimpleName) || "").trim();
    if (sname) g.simpleName = sname.slice(0, Math.max(1, Number(constRow.short_name_word_limit) || 2));
    const sect = Number(body && body.GuildSect) || 0;
    if (sect > 0) { g.sect = sect; g.sectId = sect; }
    const bannerColor = Number(body && body.GuildBannerColor) || 0;
    if (bannerColor > 0) g.bannerColor = bannerColor;
    const wxInfo = String((body && body.WxInfo) || "").trim();
    if (wxInfo) g.wechatInfo = wxInfo;
    const changed = evaluateTasks(s);
    store.save();
    persistGuildRegistry();
    const out = [
      { name: "SCCreateGuildResp", obj: { Result: 0, NewGuildId: g.id } },
      { name: "SCPlayerSelfGuildInfosResp", obj: selfGuildInfoObj(s) }
    ];
    if (canAfford && cost.length) out.push(itemListPush(s));
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSGuildQueryReq: function (ctx, body) {
    const s = store.get();
    syncPlayerGuild(s);
    if (!s.guild) {
      return [{
        name: "SCGuildQueryResp",
        obj: { Result: 0, GuildInfo: guildPreviewObj(s), MemberInfos: [] }
      }];
    }
    const g = guildState(s);
    return [{
      name: "SCGuildQueryResp",
      obj: { Result: 0, GuildInfo: guildBasicObj(s), MemberInfos: guildMembers(g, s).map(function (m) { return guildMemberInfoObj(s, m); }) }
    }];
  },

  CSGuildMainInfoReq: function (ctx, body) {
    const s = store.get();
    syncPlayerGuild(s);
    if (!s.guild) {
      return [{
        name: "SCGuildMainInfoResp",
        obj: {
          Result: 1,
          GuildInfo: { GuildID: 0, GuildName: "", GuildSimpleName: "", GuildSect: 0, MemberCount: 0, Level: 1, PresidentRoleId: 0, PresidentName: "" },
          MemberInfos: [],
          LogInfos: [],
          LogInfosV2: [],
          StarData: { TotalStars: 0, BfData: [], CrossThronData: [] },
          GuildHallBasicInfo: {},
          PositionCustomNames: [],
          RegionBuildingNum: 0,
          RemainDeclareCount: 0,
          RemainDeclareRecoverSec: 0,
          ComeOnCoolDownMs: 0,
          ComeOnFreeMap: {},
          TransferPresidentCountdownSec: 0
        }
      }];
    }
    const g = guildState(s);
    guildMaterialTimes(s);
    store.save();
    return [{
      name: "SCGuildMainInfoResp",
      obj: {
        Result: 0,
        GuildInfo: guildBasicObj(s),
        MemberInfos: guildMembers(g, s).map(function (m) { return guildMemberInfoObj(s, m); }),
        LogInfos: [],
        LogInfosV2: guildLogListObj(g),
        StarData: guildStarObj(s),
        GuildHallBasicInfo: guildHallObj(s),
        PositionCustomNames: [],
        RegionBuildingNum: 0,
        RemainDeclareCount: 0,
        RemainDeclareRecoverSec: 0,
        ComeOnCoolDownMs: 0,
        ComeOnFreeMap: {},
        TransferPresidentCountdownSec: 0
      }
    }];
  },

  CSQueryGuildStarInfoReq: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCQueryGuildStarInfoResp", obj: { StarData: guildStarObj(s) } }];
  },

  CSGuildMemberInfosReq: function (ctx, body) {
    const s = store.get();
    syncPlayerGuild(s);
    if (!s.guild) return [{ name: "SCGuildMemberInfosResp", obj: { Result: 1, GuildId: 0, MemberInfos: [] } }];
    const g = guildState(s);
    store.save();
    return [{
      name: "SCGuildMemberInfosResp",
      obj: { Result: 0, GuildId: g.id, MemberInfos: guildMembers(g, s).map(function (m) { return guildMemberInfoObj(s, m); }) }
    }];
  },

  CSGetAllGuildListReq: function (ctx, body) {
    const s = store.get();
    const list = allGuilds().map(function (g) { return guildBasicObjForGuild(s, g); });
    return [{
      name: "SCGetAllGuildListResp",
      obj: {
        CurPageIndex: Number(body && body.CurPageIndex) || 1,
        Guilds: list,
        FocusGuilds: [],
        EOL: true
      }
    }];
  },

  CSGetSuggestGuildListReq: function (ctx, body) {
    const s = store.get();
    const list = allGuilds().slice(0, 10).map(function (g) { return guildBasicObjForGuild(s, g); });
    return [{ name: "SCGetSuggestGuildListResp", obj: { Guilds: list } }];
  },

  CSSearchGuildReq: function (ctx, body) {
    const s = store.get();
    const name = String((body && (body.Name || body.GuildName)) || "").trim();
    const guildId = Number(body && (body.GuildID || body.GuildId)) || 0;
    const list = allGuilds().filter(function (g) {
      if (guildId > 0) return Number(g.id) === guildId;
      if (!name) return true;
      return String(g.name || "").indexOf(name) >= 0;
    }).map(function (g) { return guildBasicObjForGuild(s, g); });
    return [{ name: "SCSearchGuildResp", obj: { Guilds: list } }];
  },

  CSGuildApplyJoinReq: function (ctx, body) {
    const s = store.get();
    syncPlayerGuild(s);
    const guildId = Number(body && body.GuildId) || 0;
    if (s.guild) {
      return [{
        name: "SCGuildApplyJoinResp",
        obj: { Result: 1, IsDirect: false, GuildId: guildId, IsTranster: false }
      }];
    }
    const g = guildById(guildId);
    if (!g) {
      return [{
        name: "SCGuildApplyJoinResp",
        obj: { Result: 2, IsDirect: false, GuildId: guildId, IsTranster: false }
      }];
    }
    guildState({ player: s.player, guild: g });
    if (!Array.isArray(g.applies)) g.applies = [];
    if (!g.applies.some(function (a) { return Number(a.roleId) === Number(s.player.roleId); })) {
      const session = getSession(ctx);
      g.applies.push({
        roleId: s.player.roleId,
        userId: s.player.userId,
        saveKey: session && session.saveKey ? session.saveKey : "",
        name: s.player.name,
        professionId: s.player.professionId,
        sex: s.player.sex,
        battleScore: playerCombatScore(s),
        applyTimestamp: Date.now()
      });
    }
    s.guildApply = { guildId: Number(g.id), applyTimestamp: Date.now() };
    persistGuildRegistry();
    store.save();
    return [
      { name: "SCPlayerSelfGuildInfosResp", obj: selfGuildInfoObj(s) },
      {
        name: "SCGuildApplyJoinResp",
        obj: { Result: 0, IsDirect: false, GuildId: Number(g.id), IsTranster: false }
      }
    ];
  },

  CSOneClickJoinGuildReq: function (ctx, body) {
    const s = store.get();
    syncPlayerGuild(s);
    if (s.guild) {
      return [{ name: "SCOneClickJoinGuildResp", obj: { Result: 1 } }];
    }
    const g = allGuilds().find(function (x) { return (x.members || []).length < 50; });
    if (!g) {
      return [{ name: "SCOneClickJoinGuildResp", obj: { Result: 1 } }];
    }
    guildState({ player: s.player, guild: g });
    if (!(g.members || []).some(function (m) { return Number(m.roleId) === Number(s.player.roleId); })) {
      g.members.push({ roleId: s.player.roleId, position: 12, joinTimestamp: Date.now(), name: s.player.name, professionId: s.player.professionId, sex: s.player.sex, battleScore: playerCombatScore(s) });
      if (Array.isArray(g.applies)) g.applies = g.applies.filter(function (a) { return Number(a.roleId) !== Number(s.player.roleId); });
    }
    s.guild = g;
    s.guildApply = null;
    const changed = evaluateTasks(s);
    persistGuildRegistry();
    store.save();
    const out = [
      { name: "SCPlayerSelfGuildInfosResp", obj: selfGuildInfoObj(s) },
      { name: "SCOneClickJoinGuildResp", obj: { Result: 0 } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  // ---- item use (consumables: just consume and echo) ----
  CSUseItemReq: function (ctx, body) {
    const s = store.get();
    const itemId = Number(body && body.ItemId) || 0;
    const rawCount = Number(body && body.Count);
    const beforeSnap = buildQueue.queueStateSnapshot(s, config, Date.now());
    const beforeVipEnd = vip.vipEndTimeSec(s);
    const beforeVipExp = Number(s.items["40"]) || 0;
    const beforeBuildings = buildingSnapshotMap(s);
    const res = applyItemUse(s, itemId, rawCount, body && body.SelectItems, Date.now());
    if (!res.ok) {
      return [
        { name: "SCUseItemResp", obj: { ItemId: itemId, Count: 0, RewardItems: [] } },
        { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
      ];
    }
    const completedBuildings = settleExpiredBuildings(s, Date.now());
    const taskChanged = evaluateTasks(s);
    store.save();
    const out = [
      { name: "SCUseItemResp", obj: { ItemId: itemId, Count: res.consumed, RewardItems: res.rewards } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
    const afterSnap = buildQueue.queueStateSnapshot(s, config, Date.now());
    const queueChanged = afterSnap.count !== beforeSnap.count;
    const queuePrivilegeChanged = queueChanged || afterSnap.sig !== beforeSnap.sig;
    if (res.privilegeChanged || queuePrivilegeChanged) {
      out.push({ name: "SCPrivilegeCardInfoNotify", obj: social.privilegeNotify(s, "") });
    }
    if (vip.vipEndTimeSec(s) !== beforeVipEnd || (Number(s.items["40"]) || 0) !== beforeVipExp) {
      out.push({ name: "SCRoleInfoUpdate", obj: { Role: roleInfo(s.player, s) } });
    }
    if (queuePrivilegeChanged) {
      out.push({ name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } });
    }
    buildingChangeFrames(s, beforeBuildings, completedBuildings, true).forEach(function (f) { out.push(f); });
    const taskPush = taskChangedPush(s, taskChanged);
    if (taskPush) out.push(taskPush);
    return out;
  },

  CSBuildingModuleLevelUpReq: function (ctx, body) {
    const s = store.get();
    const buildingId = Number(body && body.BuildingId) || 0;
    const moduleType = Number(body && body.ModuleType) || 0;
    let upgraded = false;
    let b = buildingRow(s, buildingId);
    if (b && moduleType > 0) {
      if (!b.modules || typeof b.modules !== "object") b.modules = {};
      const cur = Number(b.modules[String(moduleType)]) || 0;
      const modRow = config.buildingModule(moduleType, cur);
      if (modRow) {
        const consume = config.pairsToItems(modRow.consume || []);
        const canAfford = consume.every(function (it) {
          return (Number(s.items[String(it.ItemId)]) || 0) >= Number(it.ItemNum);
        });
        if (canAfford) {
          consume.forEach(function (it) {
            const key = String(it.ItemId);
            const left = (Number(s.items[key]) || 0) - Number(it.ItemNum);
            if (left > 0) s.items[key] = left; else delete s.items[key];
            progressTrack.trackItemSpent(s, it.ItemId, it.ItemNum);
          });
          b.modules[String(moduleType)] = cur + 1;
          upgraded = true;
          store.save();
        }
      }
    }
    const changed = evaluateTasks(s);
    if (changed.length) store.save();
    // Snapshot BEFORE SCMiningInfoModuleLevelUpResp: the client's OnModuleLevelUp
    // reads BuildingData (new ModuleLevel / disciple capacity) synchronously.
    const out = [
      { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) },
      { name: "SCBuildingModuleLevelUpResp", obj: { BuildingId: buildingId, ModuleType: moduleType } }
    ];
    if (upgraded && buildingNeedsDiscipleRefreshFrame(buildingId)) {
      out.push({ name: "SCBuildingChangeApprenticeV2", obj: { BuildingIds: [buildingId] } });
    }
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  // ---- building: fairy assignment / speed up / refresh ----
  CSBuildingChangeFairyV2: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.Id) || 0;
    const fairyId = Number(body && body.NewFairyId) || 0;
    // A fairy can only be stationed in a single building; clear the others or
    // the same fairy shows up in two buildings after a refresh.
    const ownedFairy = fairyId === 0 || (s.fairies || []).some(function (f) {
      return Number(f.cfgId) === fairyId;
    });
    if (fairyId && ownedFairy) {
      s.buildings.forEach(function (other) {
        if (!Array.isArray(other.fairys)) other.fairys = [];
        if (Number(other.id) !== id) {
          other.fairys = other.fairys.filter(function (f) { return Number(f) !== fairyId; });
        }
      });
    }
    const b = s.buildings.find(function (x) { return Number(x.id) === id; });
    if (b && ownedFairy) {
      b.fairys = fairyId ? [fairyId] : [];
      store.save();
    }
    const changed = evaluateTasks(s);
    if (changed.length) store.save();
    const out = [
      { name: "SCBuildingChangeFairyV2", obj: { Id: id, BuildingId2: id } },
      { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) },
      { name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSBuildingSpeedUpV2: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.Id) || 0;
    const b = buildingRow(s, id);
    const now = Date.now();
    let completed = false;
    let oldLevel = b ? (Number(b.level) || 0) : 0;
    let newLevel = oldLevel;
    let touched = false;
    if (b && Number(b.upgradeEnd) > 0) {
      const end = Number(b.upgradeEnd);
      if (body && body.Lingyu) {
        const leftMs = Math.max(0, end - now);
        const price = lingyuPriceForMs(leftMs);
        if (price <= 0 || (Number(s.items["2"]) || 0) >= price) {
          if (price > 0) {
            const left = (Number(s.items["2"]) || 0) - price;
            if (left > 0) s.items["2"] = left; else delete s.items["2"];
            progressTrack.trackItemSpent(s, 2, price);
          }
          const res = completeBuildingUpgrade(s, b);
          completed = res.changed;
          oldLevel = res.oldLevel;
          newLevel = res.newLevel;
          touched = true;
        }
      } else if (Array.isArray(body && body.CostItems) && body.CostItems.length) {
        const agg = {};
        let validShape = true;
        body.CostItems.forEach(function (it) {
          const iid = Number(it && it.ItemId) || 0;
          const n = Math.floor(Number(it && it.Count) || 0);
          if (!(iid > 0) || !(n > 0)) { validShape = false; return; }
          agg[iid] = (agg[iid] || 0) + n;
        });
        const itemRows = config.table("item_tbitems") || [];
        const saleItemsOnly = validShape && Object.keys(agg).length > 0 && Object.keys(agg).every(function (k) {
          const iid = Number(k);
          const per = speedupItemDurationMs(iid);
          if (!(per > 0)) return false;
          const cfg = itemRows.find(function (r) { return Number(r.id) === iid; });
          const ft = cfg ? Number(cfg.func_type) || 0 : 0;
          // Only generic Time(8) / TimeBuilding(801) speed-up items are allowed.
          return ft === 8 || ft === 801;
        });
        const affordable = saleItemsOnly && Object.keys(agg).every(function (k) {
          return (Number(s.items[k]) || 0) >= agg[k];
        });
        if (affordable) {
          let speedMs = 0;
          Object.keys(agg).forEach(function (k) {
            const count = agg[k];
            const left = (Number(s.items[k]) || 0) - count;
            if (left > 0) s.items[k] = left; else delete s.items[k];
            progressTrack.trackItemSpent(s, k, count);
            speedMs += speedupItemDurationMs(Number(k)) * count;
          });
          progressTrack.trackSpeedUpMs(s, speedMs);
          const after = end - speedMs;
          if (after <= now) {
            const res = completeBuildingUpgrade(s, b);
            completed = res.changed;
            oldLevel = res.oldLevel;
            newLevel = res.newLevel;
          } else {
            b.upgradeEnd = after;
          }
          touched = true;
        }
      } else {
        // Free speed-up path (Luxiaoban): only finish when the remaining time is free.
        const leftMs = Math.max(0, end - now);
        if (lingyuPriceForMs(leftMs) <= 0) {
          const res = completeBuildingUpgrade(s, b);
          completed = res.changed;
          oldLevel = res.oldLevel;
          newLevel = res.newLevel;
          touched = true;
        }
      }
    }
    const changed = evaluateTasks(s);
    if (touched || changed.length) store.save();
    const out = [
      { name: "SCBuildingInfoV2", obj: buildingInfoObj(s) },
      { name: "SCBuildingSpeedUpV2", obj: { Id: id, LeftItems: [] } }
    ];
    if (completed) {
      out.push({ name: "SCBuildingLevelUpV2", obj: { Id: id } });
      out.push({ name: "SCBuildingRefreshV2", obj: { Id: id, Reason: BUILDING_REFRESH_REASON_LEVELUP } });
      if (buildingNeedsDiscipleRefreshFrame(id)) {
        out.push({ name: "SCBuildingChangeApprenticeV2", obj: { BuildingIds: [id] } });
      }
    }
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    if (touched || completed) {
      out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
      out.push({ name: "SCPropUpdate", obj: { Props: rolePropsObj(s) } });
    }
    if (completed) {
      pushBuildingCompletionSideEffects(s, out, id, oldLevel, newLevel);
      store.save();
    }
    return out;
  },

  CSBuildingRefreshV2: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.Id) || 0;
    const rawReason = Number(body && body.Reason);
    const reason = rawReason === 1 ? BUILDING_REFRESH_REASON_ONSHOW : BUILDING_REFRESH_REASON_LEVELUP;
    if (s) {
      const now = Date.now();
      const completed = settleExpiredBuildings(s, now);
      const changed = evaluateTasks(s);
      if (changed.length) store.save();
      // Building data BEFORE the REFRESH notification: the client's
      // OnBuildingRefresh -> UpdateBuilding() must read the fresh snapshot.
      const out = [{ name: "SCBuildingInfoV2", obj: buildingInfoObj(s) }];
      const completedIds = {};
      completed.forEach(function (c) {
        completedIds[String(c.id)] = true;
        out.push({ name: "SCBuildingRefreshV2", obj: { Id: Number(c.id), Reason: BUILDING_REFRESH_REASON_LEVELUP } });
        if (buildingNeedsDiscipleRefreshFrame(c.id)) {
          out.push({ name: "SCBuildingChangeApprenticeV2", obj: { BuildingIds: [Number(c.id)] } });
        }
        pushBuildingCompletionSideEffects(s, out, c.id, c.oldLevel, c.newLevel);
      });
      if (!(id > 0 && completedIds[String(id)])) {
        out.push({ name: "SCBuildingRefreshV2", obj: { Id: id, Reason: reason } });
      }
      const push = taskChangedPush(s, changed);
      if (push) out.push(push);
      return out;
    }
    return [{
      name: "SCBuildingRefreshV2",
      obj: { Id: id, Reason: reason }
    }];
  },

  // ---- tasks: claim completed task rewards ----
  CSTaskGetRewardReq: function (ctx, body) {
    const s = store.get();
    const ids = ((body && body.TaskIds) || []).map(Number);
    const granted = [];
    const claimed = [];
    (s.tasks || []).forEach(function (t) {
      if (t.status !== 1) return;
      // 宾果格子任务只能通过 CSActGetBingoTaskReawrdReq 领取，避免绕过
      // claimedGroups 同步与连线/大奖校验。
      if (isBingoTaskId(t.taskId)) return;
      if (ids.length && ids.indexOf(t.taskId) < 0) return;
      t.status = 2;
      t.progress = Math.max(1, t.progress || 0);
      claimed.push(taskStruct(t));
      // 奖励严格按 task_tbtask.reward 发，不写死数值。
      config.taskRewards(t.taskId).forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        granted.push(it);
      });
    });
    // 领奖同时累积战令经验（真实行为驱动升级）。
    if (granted.length) battlePassAddExp(s, 1);
    const changed = evaluateTasks(s);
    store.save();
    const out = [
      // 只回传本次领取的任务；客户端 OnRewardGet 会按 Tasks 展开奖励弹窗/飞行动画。
      { name: "SCTaskGetRewardResp", obj: { RoleId: s.player.roleId, Tasks: claimed } }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    return out;
  },

  // 章节领奖：客户端 OnChapterRewardGet 通过 GetRewardContent(Tasks, ChapterId)
  // 展示“章节奖励 + Tasks 中各任务的奖励”。因此 Tasks 只能包含本次领章节奖励时
  // 顺带补领的本章已完成任务；新章节任务改由 SCTaskChangedNotifyResp 单独同步，
  // 不能回传全量任务快照，否则弹窗会把全部章节/日常/成长任务奖励重复展开。
  CSTaskGetChapterRewardReq: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    const currentId = Number(s.chapterId) || 101;
    const chapterId = Number(body && body.ChapterId) || currentId;
    const chapter = config.taskChapter(chapterId);
    const group = chapter ? (chapter.task_group || []).map(Number) : [];
    const tasks = s.tasks || [];
    // The client enables the chapter reward button once every task is Finished
    // (status 1) or Received (status 2). Match that instead of requiring every
    // individual reward to be claimed first, which silently no-oped the claim.
    const unfinished = group.filter(function (id) {
      const t = tasks.find(function (x) { return Number(x.taskId) === id; });
      return !t || Number(t.status) < 1;
    });
    if (!s.chapterReceived || typeof s.chapterReceived !== "object") s.chapterReceived = {};
    const alreadyReceived = !!s.chapterReceived[String(chapterId)];
    // 非法/重复请求（如双击重复领、旧章节重放、还有未完成任务）：
    // 不重复发奖、不推进章节，也不回带 ChapterId 的空壳响应（客户端收到会误弹奖励/特效）。
    if (!chapter || !group.length || unfinished.length > 0 || alreadyReceived || chapterId !== currentId) {
      return [];
    }
    const claimed = [];
    let claimedAny = false;
    // 章节按钮允许在任务“已完成未领奖(status=1)”时点击；顺带领取这些任务奖励，
    // 避免章节推进后旧任务在客户端章节页不可见而漏发奖励。
    group.forEach(function (id) {
      const t = tasks.find(function (x) { return Number(x.taskId) === Number(id); });
      if (!t || Number(t.status) !== 1) return;
      t.status = 2;
      t.progress = Math.max(1, Number(t.progress) || 0);
      claimed.push(taskStruct(t));
      claimedAny = true;
      config.taskRewards(t.taskId).forEach(function (it) { addItem(s, it.ItemId, it.ItemNum); });
    });
    if (claimedAny) battlePassAddExp(s, 1);
    config.pairsToItems(chapter.reward).forEach(function (it) { addItem(s, it.ItemId, it.ItemNum); });
    s.chapterReceived[String(chapterId)] = true;
    const nextId = Number(chapter.next_chapter_id) || chapterId;
    const syncMap = new Map();
    let taskChanged = [];
    if (nextId !== chapterId) {
      s.chapterId = nextId;
      const nextChapter = config.taskChapter(nextId);
      const existing = new Set(tasks.map(function (t) { return Number(t.taskId); }));
      const sandbox = store.sandboxMode();
      ((nextChapter && nextChapter.task_group) || []).forEach(function (id, i) {
        const nid = Number(id);
        let nt = existing.has(nid) ? tasks.find(function (x) { return Number(x.taskId) === nid; }) : null;
        if (!nt) {
          nt = {
            taskId: nid,
            progress: sandbox ? 1 : 0,
            status: sandbox ? 1 : 0,
            createTime: Date.now(),
            expiredTime: 0,
            order: 300 + i
          };
          tasks.push(nt);
          existing.add(nid);
        }
        syncMap.set(nid, taskStruct(nt));
      });
      if (!sandbox) taskChanged = evaluateTasks(s);
    }
    taskChanged.forEach(function (t) { syncMap.set(Number(t.TaskId), t); });
    store.save();
    const out = [{
      name: "SCTaskGetChapterRewardResp",
      obj: {
        RoleId: p.roleId,
        ChapterId: chapterId,
        Tasks: claimed,
        CurChapterId: Number(s.chapterId) || chapterId,
        // Only the chapter just claimed is "received"; the new current one is not.
        CurChapterReceived: Number(s.chapterId) === chapterId
      }
    }];
    const push = taskChangedPush(s, Array.from(syncMap.values()));
    if (push) out.push(push);
    out.push({ name: "SCItemListResp", obj: { RoleId: p.roleId, ItemList: itemListObj(s) } });
    return out;
  },

  CSDelegationPersonalInfoReq: function (ctx, body) {
    const s = store.get();
    return [{
      name: "SCDelegationPersonalInfoResp",
      obj: {
        DelegationInfos: delegationInfos(s),
        Level: 1,
        AssistCount: 0,
        RobCount: 0,
        StartCount: 0
      }
    }];
  },

  CSStartDelegationReq: function (ctx, body) {
    const s = store.get();
    const infos = delegationInfos(s);
    const id = Number(body && body.Id) || 0;
    const taskId = Number(body && body.TaskId) || 0;
    const task = infos.find(function (t) { return (id && t.Id === id) || (taskId && t.TaskId === taskId); });
    if (task && task.Status === 0) {
      const cfg = config.delegationTask(task.TaskId);
      const sec = cfg ? Math.max(3, Number(cfg.time) || 30) : 30;
      task.Status = 1;
      task.Fairys = ((body && body.Fairys) || []).map(Number);
      task.Apprentices = ((body && body.Apperentices) || []).map(Number);
      task.StartTsMs = Date.now();
      task.EndTsMs = task.StartTsMs + sec * 1000;
      store.save();
    }
    return [
      { name: "SCStartDelegationResp", obj: {} },
      {
        name: "SCDelegationPersonalInfoResp",
        obj: { DelegationInfos: infos, Level: 1, AssistCount: 0, RobCount: 0, StartCount: 1 }
      }
    ];
  },

  CSCompleteDelegationReq: function (ctx, body) {
    const s = store.get();
    const infos = delegationInfos(s);
    const requested = Array.from(new Set(((body && body.Id) || []).map(Number).filter(function (n) { return n > 0; })));
    const ids = requested;
    const now = Date.now();
    const items = [];
    const logs = [];
    infos.forEach(function (t) {
      if (t.Status !== 1) return;
      // An empty Id list must not mean "complete everything"; only explicitly
      // listed tasks can be settled.
      if (ids.indexOf(Number(t.Id)) < 0) return;
      // Honour the advertised completion timestamp; early completion is rejected.
      if (Number(t.EndTsMs) > now) return;
      const cfg = config.delegationTask(t.TaskId);
      const reward = (cfg && cfg.reward) || [];
      const logItems = [];
      reward.forEach(function (pair) {
        const itemId = Number(pair[0]);
        const count = Number(pair[1]);
        if (itemId > 0 && count > 0) {
          addItem(s, itemId, count);
          items.push({ ItemId: itemId, ItemNum: count });
          logItems.push({ ItemId: itemId, ItemNum: count });
        }
      });
      t.Status = 2;
      logs.push({
        Type: 1,
        TaskId: t.TaskId,
        DelegationId: Number(t.Id) || 0,
        ProfessionId: s.player.professionId,
        Name: (cfg && cfg.name) || "",
        GuildName: s.guild ? s.guild.name : "",
        TimestampMs: now,
        Skins: [],
        Items: logItems,
        RoleId: s.player.roleId,
        HeadUrl: "",
        ServerId: s.player.serverId,
        GuildSimpleName: s.guild ? (s.guild.simpleName || s.guild.name || "") : "",
        EmojiId: 0
      });
    });
    s.delegation.infos = infos.filter(function (t) { return t.Status !== 2; });
    if (logs.length) {
      s.delegation.logs = logs.concat(s.delegation.logs || []).slice(0, 50);
    }
    store.save();
    return [
      { name: "SCCompleteDelegationResp", obj: { Items: items, Logs: logs } },
      {
        name: "SCDelegationPersonalInfoResp",
        obj: { DelegationInfos: s.delegation.infos, Level: 1, AssistCount: 0, RobCount: 0, StartCount: 1 }
      },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSRefreshDelegationReq: function (ctx, body) {
    const s = store.get();
    const infos = delegationInfos(s);
    const lockIds = ((body && body.LockTaskIds) || []).map(Number).filter(function (n) { return n > 0; });
    const today = todayKey(Date.now());
    if (s.delegation.refreshDay !== today) {
      s.delegation.refreshDay = today;
      s.delegation.refreshCount = 0;
    }
    const refreshCount = Number(s.delegation.refreshCount) || 0;
    // First refresh each day is free; later refreshes cost 100 灵玉 and are
    // capped at 5 per day.
    let cost = refreshCount === 0 ? 0 : 100;
    let charged = false;
    if (refreshCount >= 5) return [{ name: "SCRefreshDelegationResp", obj: { DelegationInfos: infos } }];
    if (cost > 0) {
      if ((Number(s.items["2"]) || 0) < cost) {
        return [{ name: "SCRefreshDelegationResp", obj: { DelegationInfos: infos } }];
      }
      s.items["2"] = Number(s.items["2"]) - cost;
      if (!s.items["2"]) delete s.items["2"];
      progressTrack.trackItemSpent(s, 2, cost);
      charged = true;
    }
    // Accepted (Status=1) tasks and tasks named in LockTaskIds stay untouched.
    const locked = new Set(lockIds);
    const keep = [];
    const replaceCount = [];
    infos.forEach(function (t) {
      if (Number(t.Status) === 1 || locked.has(Number(t.Id)) || locked.has(Number(t.TaskId))) {
        keep.push(t);
      } else {
        replaceCount.push(t);
      }
    });
    // Sample a fresh board from gvg_delegation_tbgvgdelegationpool (key=1001).
    const poolRows = config.table("gvg_delegation_tbgvgdelegationpool") || [];
    const pool = poolRows.find(function (r) { return Number(r.key) === 1001; }) || poolRows[0] || null;
    const pickWeighted = function (list) {
      if (!Array.isArray(list) || !list.length) return 0;
      const total = list.reduce(function (a, p) { return a + Math.max(1, Number(p[1]) || 1); }, 0);
      let roll = Math.random() * total;
      for (let i = 0; i < list.length; i++) {
        roll -= Math.max(1, Number(list[i][1]) || 1);
        if (roll <= 0) return Number(list[i][0]) || 0;
      }
      return Number(list[list.length - 1][0]) || 0;
    };
    const wantTaskIds = [];
    if (pool) {
      const n1 = Number(pool.task1_count) || 0;
      for (let i = 0; i < n1; i++) wantTaskIds.push(pickWeighted(pool.task1_pool));
      const n3 = Number(pool.task3_count) || 0;
      for (let i = 0; i < n3; i++) wantTaskIds.push(pickWeighted(pool.task3_pool));
      const ns = Number(pool.spe_task_count) || 0;
      for (let i = 0; i < ns; i++) wantTaskIds.push(pickWeighted(pool.spe_task_pool));
    }
    const fresh = [];
    while (wantTaskIds.length < replaceCount.length) wantTaskIds.push(0);
    for (let i = 0; i < replaceCount.length; i++) {
      let taskId = wantTaskIds[i];
      if (!(taskId > 0) || !config.delegationTask(taskId)) {
        // Fall back to the low-star board rows when the pool is exhausted.
        const fallback = [300101, 300102, 300103, 300104][i % 4];
        taskId = fallback;
      }
      const curl = replaceCount[i];
      // Keep the same instance slot id for replaced tasks so the UI list stays stable.
      fresh.push(newDelegationTask(s, taskId, curl.Id));
    }
    s.delegation.nextId = Math.max(Number(s.delegation.nextId) || 900001, keep.concat(fresh).reduce(function (m, t) { return Math.max(m, Number(t.Id) || 0); }, 0) + 1);
    s.delegation.infos = keep.concat(fresh);
    s.delegation.refreshCount = refreshCount + 1;
    store.save();
    const out = [{
      name: "SCRefreshDelegationResp",
      obj: { DelegationInfos: s.delegation.infos }
    }];
    if (charged) out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    return out;
  },

  CSDelegationPersonalLogReq: function (ctx, body) {
    const s = store.get();
    const logs = (s.delegation && Array.isArray(s.delegation.logs)) ? s.delegation.logs : [];
    return [{ name: "SCDelegationPersonalLogResp", obj: { Logs: logs.slice(0, 50) } }];
  },

  CSDelegationTaskLogReq: function (ctx, body) {
    const s = store.get();
    const id = Number(body && body.Id) || 0;
    const all = (s.delegation && Array.isArray(s.delegation.logs)) ? s.delegation.logs : [];
    const logs = all.filter(function (l) {
      return id <= 0 || Number(l.TaskId) === id || Number(l.DelegationId) === id;
    });
    return [{ name: "SCDelegationTaskLogResp", obj: { Logs: logs.slice(0, 50) } }];
  },

  // 斗法台（SLG 竞技场）主界面：客户端打开面板时请求列表与排行。
  // 所有时间字段必须是毫秒，且 now 必须落在 [PrepareSeconds, EndSeconds) 内，
  // 否则客户端 GetArenaStatus() 返回 Close 并立即关闭 SLGArenaMainPop。
  CSGVGDouFaListReq: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    const w = arenaWindow(s, now);
    const battleCfgId = Number(w.battle.cfgId) || 1001;
    const list = [{
      Base: arenaBaseObj(battleCfgId, w.battle),
      Info: arenaInfoObj(s, battleCfgId),
      SelfRank: arenaSelfRankObj(s, battleCfgId),
      DefendCombat: playerCombatScore(s),
      AttackCombat: playerCombatScore(s)
    }];
    // 天元会武（巅峰赛，doufa_type=3）与普通斗法台共用同一活动窗口，
    // 这样客户端 PeakArenaData 能从 GVGDouFaList 中发现并打开巅峰赛入口。
    const peakCfg = (config.doufaArenas() || []).find(function (r) { return Number(r.doufa_type) === 3; }) || null;
    if (peakCfg) {
      const peakCfgId = Number(peakCfg.id);
      list.push({
        Base: arenaBaseObj(peakCfgId, w.battle),
        Info: arenaInfoObj(s, peakCfgId),
        SelfRank: arenaSelfRankObj(s, peakCfgId),
        DefendCombat: playerCombatScore(s),
        AttackCombat: playerCombatScore(s)
      });
    }
    store.save();
    const out = [{
      name: "SCGVGDouFaListResp",
      obj: {
        RoleId: s.player.roleId,
        GVGDouFaList: list,
        // 不提供预告赛区：否则同一个 CfgId 会被客户端判定为 Preview，主面板就没有“挑战”。
        GVGDouFaPreviewList: [],
        GVGDouFaLazyList: []
      }
    }];
    // 客户端 CheckJoinedArena() 依赖 SelfRankData，而它只由 SCGVGDouFaRankResp 写入；
    // 主动补一页真实排行（含自己），否则主面板只会显示“去提升”。
    out.push({
      name: "SCGVGDouFaRankResp",
      obj: {
        RoleId: s.player.roleId,
        CfgId: battleCfgId,
        SelfRank: arenaSelfRankObj(s, battleCfgId),
        RankList: arenaRankBots(s, battleCfgId, 10)
      }
    });
    return out;
  },

  // 挑战对手列表（客户端点“挑战”后打开）
  CSGetGVGDouFaDefendListReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    const refresh = !!(body && body.Refesh);
    let cost = 0;
    if (refresh) {
      const c = arenaCfgState(s, cfgId);
      const cur = Number(c.matchRefreshCnt) || 0;
      const cfg = config.doufaArena(cfgId) || {};
      (cfg.match_refresh || []).forEach(function (pair) {
        if (cur + 1 >= Number(pair[0])) cost = Number(pair[1]) || 0;
      });
      const have = Number(s.items["2"]) || 0;
      if (cost > 0 && have < cost) {
        return [{
          name: "SCGetGVGDouFaDefendListResp",
          obj: {
            RoleId: s.player.roleId,
            CfgId: cfgId,
            DefendList: arenaDefendList(s, cfgId).map(function (d) { return arenaRankStruct(s, d); }),
            Info: arenaInfoObj(s, cfgId)
          }
        }];
      }
      if (cost > 0) {
        s.items["2"] = have - cost;
        if (!s.items["2"]) delete s.items["2"];
        progressTrack.trackItemSpent(s, 2, cost);
      }
      c.matchRefreshCnt = cur + 1;
      c.lastRefeshMs = Date.now();
    }
    const list = arenaDefendList(s, cfgId, refresh);
    store.save();
    const out = [{
      name: "SCGetGVGDouFaDefendListResp",
      obj: {
        RoleId: s.player.roleId,
        CfgId: cfgId,
        DefendList: list.map(function (d) { return arenaRankStruct(s, d); }),
        Info: arenaInfoObj(s, cfgId)
      }
    }];
    if (refresh && cost > 0) out.push(itemListPush(s));
    return out;
  },

  // 布阵弹窗：双方队伍
  CSGVGDouFaGetBattlePreviewReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    const defendRoleId = Number(body && body.DefendRoleId) || 0;
    const list = arenaDefendList(s, cfgId);
    const defender = list.find(function (d) { return Number(d.roleId) === defendRoleId; });
    const attacker = {
      roleId: s.player.roleId, name: s.player.name, combat: playerCombatScore(s),
      professionId: s.player.professionId, sex: s.player.sex, isSelf: true
    };
    return [{
      name: "SCGVGDouFaGetBattlePreviewResp",
      obj: {
        RoleId: s.player.roleId,
        CfgId: cfgId,
        Attacker: arenaBattleRole(s, attacker),
        Defender: defender ? arenaBattleRole(s, defender) : null,
        Attackers: [arenaBattleRole(s, attacker)],
        Defenders: defender ? [arenaBattleRole(s, defender)] : []
      }
    }];
  },

  CSGVGDouFaSetBattleReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    const c = arenaCfgState(s, cfgId);
    if (body && body.AttackBattle && typeof body.AttackBattle === "object") {
      c.attackBattle = {
        FairyInfo: body.AttackBattle.FairyInfo || {},
        SutraInfo: body.AttackBattle.SutraInfo || {},
        BuildId: Number(body.AttackBattle.BuildId) || DEFAULT_FORMATION
      };
    }
    if (body && body.DefendBattle && typeof body.DefendBattle === "object") {
      c.defendBattle = {
        FairyInfo: body.DefendBattle.FairyInfo || {},
        SutraInfo: body.DefendBattle.SutraInfo || {},
        BuildId: Number(body.DefendBattle.BuildId) || DEFAULT_FORMATION
      };
    }
    store.save();
    return [{
      name: "SCGVGDouFaSetBattleResp",
      obj: {
        RoleId: s.player.roleId,
        CfgId: cfgId,
        AttackBattle: arenaInfoObj(s, cfgId).AttackBattle,
        DefendBattle: arenaInfoObj(s, cfgId).DefendBattle,
        DefendCombat: playerCombatScore(s),
        AttackCombat: playerCombatScore(s)
      }
    }];
  },

  // 开打：服务端权威结算，同时回 Attack + AttackEnd
  CSGVGDouFaAttackReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    const list = arenaDefendList(s, cfgId);
    const defendRoleId = Number(body && body.DefendRoleId) || 0;
    const defender = list.find(function (d) { return Number(d.roleId) === defendRoleId; }) || null;
    const isDone = !!(body && body.Done);
    const isQuery = !!(body && body.Query);
    const key = cfgId + ":" + (defender ? Number(defender.roleId) : 0);
    if (!defender) {
      // Unknown target must not fall back to the first opponent.
      const selfInfo = {
        roleId: s.player.roleId, name: s.player.name, combat: playerCombatScore(s),
        professionId: s.player.professionId, sex: s.player.sex
      };
      const loseRank = arenaSelfRankObj(s, cfgId);
      const loseRespV2 = {
        Version: "",
        WinTeamId: 2,
        BattleType: 13,
        BattleId: (Date.now() % 100000000) + 1,
        Battle: {
          Attacker: arenaBattleRole(s, selfInfo),
          Defender: null
        },
        Details: {},
        Params: [],
        ErrorCode: 0
      };
      return [
        { name: "SCGVGDouFaAttackResp", obj: { RoleId: s.player.roleId, CfgId: cfgId, Info: arenaInfoObj(s, cfgId) } },
        {
          name: "SCGVGDouFaAttackEndResp",
          obj: {
            RoleId: s.player.roleId,
            CfgId: cfgId,
            Win: false,
            Info: arenaInfoObj(s, cfgId),
            RewardList: [],
            SelfRank: loseRank,
            DefendRank: null,
            RespV2: loseRespV2,
            Battle3V3RespV2: [],
            BaseScore: 0,
            ExtScore: 0,
            DefendDeltaScore: 0,
            AttackOldRank: loseRank.Rank
          }
        }
      ];
    }
    // 契约：单机服没有录播帧，所以 **任何一次 CSGVGDouFaAttackReq（含 UI 的 Query:true）
    // 都在同一批响应里直接结算**：AttackResp(Info) + AttackEndResp(+SCFightResultRespV2)。
    // 客户端若随后再补一条 Done:true，60s 内同目标直接重放同一次结算，不重复扣次数/发奖。
    const recentSettle = arenaRecentSettleBySave.get(s);
    if (isDone && !isQuery && recentSettle && recentSettle.key === key &&
        Date.now() - recentSettle.at < ARENA_RECENT_SETTLE_MS) {
      return recentSettle.responses;
    }
    const result = arenaSettle(s, cfgId, defender);
    if (!result) {
      // Challenge attempts exhausted: still finish the client battle flow with
      // an AttackEndResp (lose/abort) instead of leaving it waiting forever.
      const selfInfo = {
        roleId: s.player.roleId, name: s.player.name, combat: playerCombatScore(s),
        professionId: s.player.professionId, sex: s.player.sex
      };
      const loseRank = arenaSelfRankObj(s, cfgId);
      const loseRespV2 = {
        Version: "",
        WinTeamId: 2,
        BattleType: 13,
        BattleId: (Date.now() % 100000000) + 1,
        Battle: {
          Attacker: arenaBattleRole(s, selfInfo),
          Defender: arenaBattleRole(s, defender)
        },
        Details: {},
        Params: [],
        ErrorCode: 0
      };
      return [
        { name: "SCGVGDouFaAttackResp", obj: { RoleId: s.player.roleId, CfgId: cfgId, Info: arenaInfoObj(s, cfgId) } },
        {
          name: "SCGVGDouFaAttackEndResp",
          obj: {
            RoleId: s.player.roleId,
            CfgId: cfgId,
            Win: false,
            Info: arenaInfoObj(s, cfgId),
            RewardList: [],
            SelfRank: loseRank,
            DefendRank: arenaRankStruct(s, defender),
            RespV2: loseRespV2,
            Battle3V3RespV2: [],
            BaseScore: 0,
            ExtScore: 0,
            DefendDeltaScore: 0,
            AttackOldRank: loseRank.Rank
          }
        }
      ];
    }
    const selfRank = arenaRankStruct(s, result.selfInfo);
    const defendRank = arenaRankStruct(s, defender);
    const battleId = (Date.now() % 100000000) + 1;
    const respV2 = {
      // 单机服没有录播帧数据：Version 留空让客户端直接走结算面板，
      // 而不是尝试播放一个空录播。
      Version: "",
      WinTeamId: result.win ? 1 : 2,
      BattleType: 13, // EBattleTypeId.slg_doufa
      BattleId: battleId,
      Battle: {
        Attacker: arenaBattleRole(s, result.selfInfo),
        Defender: arenaBattleRole(s, defender)
      },
      Details: {},
      Params: [],
      ErrorCode: 0
    };
    bumpCounter(s, "arenaBattles", 1);
    const changed = evaluateTasks(s);
    store.save();
    const out = [];
    out.push({ name: "SCGVGDouFaAttackResp", obj: { RoleId: s.player.roleId, CfgId: cfgId, Info: arenaInfoObj(s, cfgId) } });
    out.push({
      name: "SCGVGDouFaAttackEndResp",
      obj: {
        RoleId: s.player.roleId,
        CfgId: cfgId,
        Win: result.win,
        Info: arenaInfoObj(s, cfgId),
        RewardList: result.rewards,
        SelfRank: selfRank,
        DefendRank: defendRank,
        RespV2: respV2,
        Battle3V3RespV2: [],
        BaseScore: result.delta,
        ExtScore: 0,
        DefendDeltaScore: -result.delta,
        AttackOldRank: result.oldRank
      }
    });
    if (result.rewards.length) out.push(itemListPush(s));
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    arenaRecentSettleBySave.set(s, { key: key, at: Date.now(), responses: out });
    return out;
  },

  CSGetGVGDouFaBattleRecordReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    const c = arenaCfgState(s, cfgId);
    return [{
      name: "SCGetGVGDouFaBattleRecordResp",
      obj: { RoleId: s.player.roleId, CfgId: cfgId, BattleRecordList: c.records || [] }
    }];
  },

  // 每日宝箱（按 attace_time 阈值领取）
  CSGVGDouFaGetStageRewardReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    const c = arenaCfgState(s, cfgId);
    const attace = Number(body && body.RewardTodayBattleCnt) || 0;
    const rows = config.doufaStageRewards(cfgId);
    const row = rows.find(function (r) { return Number(r.attace_time) === attace; });
    const items = [];
    const claimed = Array.isArray(c.claimedStageRewards) ? c.claimedStageRewards : (c.claimedStageRewards = []);
    if (row && (Number(c.todayBattleCnt) || 0) >= attace && claimed.indexOf(attace) < 0) {
      config.pairsToItems(row.reward).forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        items.push(it);
      });
      claimed.push(attace);
      c.rewardTodayBattleCnt = Math.max(Number(c.rewardTodayBattleCnt) || 0, attace);
      store.save();
    }
    const out = [{
      name: "SCGVGDouFaGetStageRewardResp",
      obj: { RoleId: s.player.roleId, CfgId: cfgId, RewardTodayBattleCnt: Number(c.rewardTodayBattleCnt) || 0, RewardList: items }
    }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSGVGDouFaAchievementRewardReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    const c = arenaCfgState(s, cfgId);
    const achievementId = Number(body && body.AchievementId) || 0;
    const cfg = config.doufaArena(cfgId) || {};
    const rows = config.doufaAchievements(Number(cfg.achievement) || 0);
    const row = rows.find(function (r) { return Number(r.id) === achievementId; });
    const items = [];
    if (!Array.isArray(c.claimedAchievements)) c.claimedAchievements = [];
    if (row && (c.claimedAchievements.indexOf(achievementId) < 0)) {
      const rankNow = Number(c.rank) || 999999;
      if (rankNow <= Number(row.rank)) {
        config.pairsToItems(row.reward).forEach(function (it) {
          addItem(s, it.ItemId, it.ItemNum);
          items.push(it);
        });
        c.claimedAchievements.push(achievementId);
        c.rewardAchievementId = Math.max(Number(c.rewardAchievementId) || 0, achievementId);
        store.save();
      }
    }
    const out = [{
      name: "SCGVGDouFaAchievementRewardResp",
      obj: { RoleId: s.player.roleId, CfgId: cfgId, RewardAchievementId: Number(c.rewardAchievementId) || 0, RewardList: items }
    }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSGVGDouFaBuyBattleCntReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    const c = arenaCfgState(s, cfgId);
    const cfg = config.doufaArena(cfgId) || {};
    const purchase = Array.isArray(cfg.battle_purchase) ? cfg.battle_purchase : [];
    const bought = Number(c.battleCntBuffer) || 0;
    const row = purchase.find(function (p) { return Number(p[0]) === bought + 1; });
    const cost = row ? Number(row[1]) : 0;
    const maxBuy = purchase.length ? Number(purchase[purchase.length - 1][0]) : 0;
    if (cost > 0 && bought < maxBuy && (Number(s.items["2"]) || 0) >= cost) {
      s.items["2"] = Number(s.items["2"]) - cost;
      if (!s.items["2"]) delete s.items["2"];
      progressTrack.trackItemSpent(s, 2, cost);
      c.battleCntBuffer = bought + 1;
      store.save();
    }
    const out = [{
      name: "SCGVGDouFaBuyBattleCntResp",
      obj: { RoleId: s.player.roleId, CfgId: cfgId, TodayBattleCnt: Number(c.todayBattleCnt) || 0, BattleCntBuffer: Number(c.battleCntBuffer) || 0 }
    }];
    out.push({ name: "SCGVGDouFaAttackResp", obj: { RoleId: s.player.roleId, CfgId: cfgId, Info: arenaInfoObj(s, cfgId) } });
    out.push(itemListPush(s));
    return out;
  },

  CSGVGDouFaLickReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    const c = arenaCfgState(s, cfgId);
    const target = Number(body && body.LickRoleId) || 0;
    const list = arenaDefendList(s, cfgId);
    const d = list.find(function (x) { return Number(x.roleId) === target; });
    if (d) {
      d.lickCnt = (Number(d.lickCnt) || 0) + 1;
      c.lickCnt = (Number(c.lickCnt) || 0) + 1;
      store.save();
    }
    return [{
      name: "SCGVGDouFaLickResp",
      obj: { RoleId: s.player.roleId, CfgId: cfgId, LickRoleId: target, BeLickCnt: (d && d.lickCnt) || 0, TodayLickCnt: Number(c.lickCnt) || 0, RewardItems: [] }
    }];
  },

  CSGVGDouFaGetKingInfoReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    return [{ name: "SCGVGDouFaGetKingInfoResp", obj: { RoleId: s.player.roleId, CfgId: cfgId, KingInfoMap: {} } }];
  },

  CSGVGDouFa3V3GetRevengeListReq: function (ctx, body) {
    const s = store.get();
    const cfgId = Number(body && body.CfgId) > 1000 ? Number(body.CfgId) : arenaCfgId(body);
    const list = douFa3v3RevengeList(s, cfgId);
    store.save();
    return [{ name: "SCGVGDouFa3V3GetRevengeListResp", obj: { Items: list, CfgId: cfgId } }];
  },

  CSGVGDouFa3V3DeleteRevengeReq: function (ctx, body) {
    const s = store.get();
    const cfgId = Number(body && body.CfgId) > 1000 ? Number(body.CfgId) : arenaCfgId(body);
    const list = douFa3v3RevengeList(s, cfgId);
    const c = arenaCfgState(s, cfgId);
    const ids = Array.isArray(body && body.RevengeRoleID) ? body.RevengeRoleID.map(Number) : [];
    if (ids.length) {
      c.revengeList = list.filter(function (item) { return ids.indexOf(Number(item.RoleID)) < 0; });
      store.save();
    }
    return [{ name: "SCGVGDouFa3V3GetRevengeListResp", obj: { Items: c.revengeList || [], CfgId: cfgId } }];
  },

  CSGVGDouFa3v3SetBattleOrderReq: function (ctx, body) {
    const s = store.get();
    const cfgId = arenaCfgId(body);
    const c = arenaCfgState(s, cfgId);
    const attack = Array.isArray(body && body.AttackFormations) ? body.AttackFormations.map(Number) : [];
    const defence = Array.isArray(body && body.DefenceFormations) ? body.DefenceFormations.map(Number) : [];
    c.battleOrder = {
      AttackFormations: attack,
      DefenceFormations: defence,
      updatedAt: Date.now()
    };
    store.save();
    return [{
      name: "SCGVGDouFa3v3SetBattleOrderResp",
      obj: {
        AttackFormations: attack,
        DefenceFormations: defence
      }
    }];
  },

  CSGVGDouFaRankReq: function (ctx, body) {
    const s = store.get();
    const cfgId = Number(body && body.CfgId) > 1000 ? Number(body.CfgId) : Number(arenaWindow(s, Date.now()).battle.cfgId) || 1001;
    const c = arenaCfgState(s, cfgId);
    const maxRank = Math.max(100, Number(c.maxRank) || 1000);
    const want = Math.max(100, Math.min(maxRank, Number(body && body.TopCnt) || 100));
    const self = arenaSelfRankObj(s, cfgId);
    const botCount = Math.max(0, want - 1);
    const rankList = [self].concat(arenaRankBots(s, cfgId, botCount));
    rankList.sort(function (a, b) { return (Number(b.Score) || 0) - (Number(a.Score) || 0); });
    rankList.forEach(function (r, i) { r.Rank = i + 1; });
    // Keep the player's stored rank/score consistent with the visible ladder.
    const selfRow = rankList.find(function (r) { return r.RoleSimple.RoleId === s.player.roleId; });
    if (selfRow) {
      c.rank = selfRow.Rank;
      c.score = selfRow.Score;
    }
    store.save();
    return [{
      name: "SCGVGDouFaRankResp",
      obj: {
        RoleId: s.player.roleId,
        CfgId: cfgId,
        SelfRank: selfRow || self,
        RankList: rankList.slice(0, want)
      }
    }];
  },

  CSGuildLogInfosReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildLogInfosResp", obj: { LogInfos: {} } }];
    return [{ name: "SCGuildLogInfosResp", obj: { LogInfos: guildLogListObj(g) } }];
  },

  // ---- 仙门管理：公告 / 旗帜 / 任命 / 踢人 / 退盟 / 转让 / 申请审批 ----
  CSGuildSetOuterNoticeReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildSetOuterNoticeResp", obj: { Result: 1 } }];
    const limit = Number(config.guildConstant().rule_word_limit) || 300;
    const notice = String((body && body.OuterNotice) || "").trim().slice(0, limit);
    g.notice = notice;
    guildLogPush(g, s, 6, s.player.name, notice.slice(0, 12));
    store.save();
    return [
      { name: "SCGuildSetOuterNoticeResp", obj: { Result: 0 } },
      { name: "SCGuildMainInfoResp", obj: { Result: 0, GuildInfo: guildBasicObj(s), MemberInfos: guildMembers(g, s).map(function (m) { return guildMemberInfoObj(s, m); }), LogInfos: [], LogInfosV2: guildLogListObj(g), StarData: guildStarObj(s), GuildHallBasicInfo: guildHallObj(s), PositionCustomNames: [], RegionBuildingNum: 0, RemainDeclareCount: 0, RemainDeclareRecoverSec: 0 } }
    ];
  },

  CSGuildSetInnerNoticeReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildSetInnerNoticeResp", obj: { Result: 1, ScheduleTag: 0 } }];
    const limit = Number(config.guildConstant().rule_word_limit) || 300;
    g.innerNotice = String((body && body.InnerNotice) || "").trim().slice(0, limit);
    guildLogPush(g, s, 6, s.player.name, "内部公告");
    store.save();
    return [{ name: "SCGuildSetInnerNoticeResp", obj: { Result: 0, ScheduleTag: 0 } }];
  },

  CSGuildSetFlagReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildSetFlagResp", obj: { Result: 1 } }];
    g.flag = Number(body && body.FlagId) || g.flag || 1;
    g.flagColor = Number(body && body.FlagColorId) || 0;
    store.save();
    return [
      { name: "SCGuildSetFlagResp", obj: { Result: 0 } },
      { name: "SCGuildMainInfoResp", obj: { Result: 0, GuildInfo: guildBasicObj(s), MemberInfos: guildMembers(g, s).map(function (m) { return guildMemberInfoObj(s, m); }), LogInfos: [], LogInfosV2: guildLogListObj(g), StarData: guildStarObj(s), GuildHallBasicInfo: guildHallObj(s), PositionCustomNames: [], RegionBuildingNum: 0, RemainDeclareCount: 0, RemainDeclareRecoverSec: 0 } }
    ];
  },

  CSGuildChangePositionReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    const target = Number(body && body.TargetPlayerId) || 0;
    const newPos = Number(body && body.NewPosition) || 0;
    if (!g) return [{ name: "SCGuildChangePositionResp", obj: { Result: 1, TargetPlayerId: target, NewPosition: newPos } }];
    const me = guildMembers(g, s).find(function (m) { return Number(m.roleId) === Number(s.player.roleId); });
    const member = guildMembers(g, s).find(function (m) { return Number(m.roleId) === target; });
    const posOk = config.guildPositions().some(function (p) { return Number(p.id) === newPos; });
    // The president seat (client position 10 / internal 1) only moves through transfer.
    if (!member || !posOk || newPos === 10 || newPos === 1 || !me || Number(me.position) !== 1 || target === Number(s.player.roleId)) {
      return [{ name: "SCGuildChangePositionResp", obj: { Result: 1, TargetPlayerId: target, NewPosition: newPos } }];
    }
    member.position = newPos;
    guildLogPush(g, s, 7, member.name || String(target), String(newPos));
    store.save();
    return [
      { name: "SCGuildChangePositionResp", obj: { Result: 0, TargetPlayerId: target, NewPosition: newPos } },
      { name: "SCGuildMemberInfosResp", obj: { Result: 0, GuildId: g.id, MemberInfos: guildMembers(g, s).map(function (m) { return guildMemberInfoObj(s, m); }) } }
    ];
  },

  CSGuildMemberKickReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    const target = Number(body && body.KickTarget) || 0;
    if (!g) return [{ name: "SCGuildMemberKickResp", obj: { Result: 1, KickTarget: target } }];
    const me = guildMembers(g, s).find(function (m) { return Number(m.roleId) === Number(s.player.roleId); });
    if (!me || Number(me.position) !== 1 || target === Number(s.player.roleId) || target === Number(g.presidentRoleId)) {
      return [{ name: "SCGuildMemberKickResp", obj: { Result: 1, KickTarget: target } }];
    }
    const before = guildMembers(g, s).length;
    g.members = guildMembers(g, s).filter(function (m) { return Number(m.roleId) !== target; });
    if (g.members.length === before) return [{ name: "SCGuildMemberKickResp", obj: { Result: 1, KickTarget: target } }];
    guildLogPush(g, s, 8, String(target), s.player.name);
    applyToOtherPlayer(target, function (st) {
      st.guild = null;
      st.guildApply = null;
    });
    store.save();
    return [
      { name: "SCGuildMemberKickResp", obj: { Result: 0, KickTarget: target } },
      { name: "SCGuildMemberInfosResp", obj: { Result: 0, GuildId: g.id, MemberInfos: g.members.map(function (m) { return guildMemberInfoObj(s, m); }) } }
    ];
  },

  CSGuildTransferPresidentReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    const target = Number(body && body.TargetPlayerId) || 0;
    const selfId = Number(s.player.roleId);
    if (!g) return [{ name: "SCGuildTransferPresidentResp", obj: { Result: 1, TargetPlayerId: target } }];
    const me = guildMembers(g, s).find(function (m) { return Number(m.roleId) === selfId; });
    const member = guildMembers(g, s).find(function (m) { return Number(m.roleId) === target; });
    const currentPresidentId = Number(g.presidentRoleId) || 0;
    // Normal transfer: only the sitting president may transfer to another member.
    // Reclaim: the immediately previous president (position 5, still a member)
    // may take the seat back by targeting themselves — this prevents the seat
    // from being permanently locked on a bot in single-player guilds.
    const isReclaim = target === selfId && !!me && Number(me.position) === 5 &&
      Number(g.lastPresidentRoleId) === selfId && currentPresidentId !== selfId;
    const canTransfer = !isReclaim && !!me && Number(me.position) === 1 && !!member && target !== selfId;
    if (!member || (!isReclaim && !canTransfer)) {
      return [{ name: "SCGuildTransferPresidentResp", obj: { Result: 1, TargetPlayerId: target } }];
    }
    const oldPresidentId = currentPresidentId || (isReclaim ? target : selfId);
    guildMembers(g, s).forEach(function (m) {
      const rid = Number(m.roleId);
      if (rid === target) m.position = 1;
      else if (rid === oldPresidentId || rid === selfId) m.position = 5;
    });
    g.lastPresidentRoleId = oldPresidentId;
    g.presidentRoleId = target;
    guildLogPush(g, s, 9, s.player.name, member.name || String(target));
    store.save();
    return [
      { name: "SCGuildTransferPresidentResp", obj: { Result: 0, TargetPlayerId: target } },
      { name: "SCGuildMemberInfosResp", obj: { Result: 0, GuildId: g.id, MemberInfos: guildMembers(g, s).map(function (m) { return guildMemberInfoObj(s, m); }) } }
    ];
  },

  CSGuildLeaveReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildLeaveResp", obj: { Result: 1 } }];
    const others = guildMembers(g, s).filter(function (m) { return Number(m.roleId) !== Number(s.player.roleId); });
    const me = guildMembers(g, s).find(function (m) { return Number(m.roleId) === Number(s.player.roleId); });
    // 盟主有其它成员时不能直接退盟（需先转让）
    if (me && Number(me.position) === 1 && others.length > 0) {
      return [{ name: "SCGuildLeaveResp", obj: { Result: 2 } }];
    }
    g.members = guildMembers(g, s).filter(function (m) { return Number(m.roleId) !== Number(s.player.roleId); });
    if (!g.members.length) {
      const reg = loadGuildRegistry();
      reg.delete(Number(g.id));
    } else if (Number(g.presidentRoleId) === Number(s.player.roleId)) {
      g.presidentRoleId = Number(g.members[0].roleId);
      g.members[0].position = 1;
    }
    s.lastLeaveGuildId = g.id;
    s.lastLeaveGuildTime = Date.now();
    s.guild = null;
    persistGuildRegistry();
    store.save();
    return [
      { name: "SCGuildLeaveResp", obj: { Result: 0 } },
      { name: "SCPlayerSelfGuildInfosResp", obj: selfGuildInfoObj(s) }
    ];
  },

  CSGuildFetchApplyInfosReq: function (ctx, body) {
    const s = store.get();
    syncPlayerGuild(s);
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildFetchApplyInfosResp", obj: { Result: 1, GuildId: 0, ApplyInfos: [] } }];
    return [{
      name: "SCGuildFetchApplyInfosResp",
      obj: { Result: 0, GuildId: g.id, ApplyInfos: guildApplyList(s).map(function (a) { return guildApplyInfoObj(s, a); }) }
    }];
  },

  CSGuildHandleApplyPlayerReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    const target = Number(body && body.Target) || 0;
    const accept = !!(body && body.IsAccept);
    if (!g) return [{ name: "SCGuildHandleApplyPlayerResp", obj: { Result: 1, Target: target, IsAccept: accept } }];
    const applies = guildApplyList(s);
    const apply = applies.find(function (a) { return Number(a.roleId) === target; });
    if (!apply) return [{ name: "SCGuildHandleApplyPlayerResp", obj: { Result: 1, Target: target, IsAccept: accept } }];
    g.applies = applies.filter(function (a) { return Number(a.roleId) !== target; });
    let resp = { Result: 0, Target: target, IsAccept: accept };
    if (accept) {
      const maxMember = Number((config.guildLevelRow(Math.max(0, (Number(g.level) || 1) - 1)) || {}).member) || 50;
      if (guildMembers(g, s).length >= maxMember) {
        resp = { Result: 2, Target: target, IsAccept: accept };
      } else {
        guildMembers(g, s).push({ roleId: target, position: 12, joinTimestamp: Date.now(), name: apply.name, professionId: apply.professionId, sex: apply.sex, battleScore: apply.battleScore });
        guildLogPush(g, s, 10, apply.name, "加入");
        if (apply.userId > 0) {
          applyToOtherPlayer(target, function (st) {
            st.guild = g;
            st.guildApply = null;
          });
        }
      }
    }
    store.save();
    return [
      { name: "SCGuildHandleApplyPlayerResp", obj: resp },
      { name: "SCGuildMemberInfosResp", obj: { Result: 0, GuildId: g.id, MemberInfos: guildMembers(g, s).map(function (m) { return guildMemberInfoObj(s, m); }) } },
      { name: "SCGuildFetchApplyInfosResp", obj: { Result: 0, GuildId: g.id, ApplyInfos: (g.applies || []).map(function (a) { return guildApplyInfoObj(s, a); }) } }
    ];
  },

  CSGuildCancelApplyReq: function (ctx, body) {
    const s = store.get();
    const guildId = Number(body && body.GuildId) || 0;
    const rec = s.guildApply || null;
    const g = guildId > 0 ? guildById(guildId) : (rec ? guildById(rec.guildId) : null);
    let removed = false;
    if (g && Array.isArray(g.applies)) {
      const before = g.applies.length;
      g.applies = g.applies.filter(function (a) { return Number(a.roleId) !== Number(s.player.roleId); });
      removed = g.applies.length !== before;
    }
    if (rec && (!guildId || Number(rec.guildId) === guildId)) {
      s.guildApply = null;
      removed = true;
    }
    persistGuildRegistry();
    store.save();
    return [{ name: "SCGuildCancelApplyResp", obj: { Result: removed ? 0 : 1, GuildId: guildId } }];
  },

  CSApplyListCheckReq: function (ctx, body) {
    const s = store.get();
    syncPlayerGuild(s);
    if (s.guildApply && !guildById(s.guildApply.guildId)) s.guildApply = null;
    const g = s.guild ? guildState(s) : (s.guildApply ? guildById(s.guildApply.guildId) : null);
    const applies = g && Array.isArray(g.applies) ? g.applies : [];
    if (!s.guild && s.guildApply && g) {
      // Keep pending apply consistent with guild state if already accepted.
      if (!g.applies || !g.applies.some(function (a) { return Number(a.roleId) === Number(s.player.roleId); })) {
        s.guildApply = null;
      }
    }
    store.save();
    return [
      { name: "SCApplyListCheckResp", obj: {} },
      { name: "SCGuildApplyChangeNtf", obj: { IsListEmpty: applies.length === 0 } }
    ];
  },

  // ---- 仙门新活跃 / 周星星 / 灵池 ----
  CSGuildNewActiveQueryReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildNewActiveQueryResp", obj: { Error: 1 } }];
    const na = guildNewActiveState(g);
    store.save();
    return [{
      name: "SCGuildNewActiveQueryResp",
      obj: {
        Error: 0,
        DailyRewardClaimed: na.dailyClaimedDay === todayKey(Date.now()),
        PersonalDailyScore: na.daily,
        PersonalWeeklyScore: na.weekly,
        GuildTotalScore: na.weekly,
        WeeklyRewardClaimed: na.weeklyClaimedWeek === String(weekStartMs(Date.now())),
        // 本地配置表里没有“仙门新活跃”奖励表，不伪造奖励。
        HasWeeklyReward: false
      }
    }];
  },

  CSGuildNewActiveClaimDailyRewardReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildNewActiveClaimDailyRewardResp", obj: { Error: 1 } }];
    const na = guildNewActiveState(g);
    const day = todayKey(Date.now());
    if (na.dailyClaimedDay === day) {
      return [{ name: "SCGuildNewActiveClaimDailyRewardResp", obj: { Error: 2, DailyRewardClaimed: true, WeekStartMs: weekStartMs(Date.now()) } }];
    }
    na.dailyClaimedDay = day;
    store.save();
    return [{
      name: "SCGuildNewActiveClaimDailyRewardResp",
      obj: { Error: 0, WeekStartMs: weekStartMs(Date.now()), DayStartMs: new Date(day + "T00:00:00Z").getTime(), PersonalScore: na.weekly, DailyScore: na.daily, DailyRewardClaimed: true, Items: [] }
    }];
  },

  CSGuildNewActiveClaimWeeklyRewardReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildNewActiveClaimWeeklyRewardResp", obj: { Error: 1 } }];
    const na = guildNewActiveState(g);
    const week = String(weekStartMs(Date.now()));
    if (na.weeklyClaimedWeek === week) {
      return [{ name: "SCGuildNewActiveClaimWeeklyRewardResp", obj: { Error: 2, Items: [], GuildWeekPoints: na.weekly, RewardPoints: 0 } }];
    }
    if (!na.weekly) {
      return [{ name: "SCGuildNewActiveClaimWeeklyRewardResp", obj: { Error: 3, Items: [], GuildWeekPoints: 0, RewardPoints: 0 } }];
    }
    na.weeklyClaimedWeek = week;
    store.save();
    return [{ name: "SCGuildNewActiveClaimWeeklyRewardResp", obj: { Error: 0, Items: [], GuildWeekPoints: na.weekly, RewardPoints: 0 } }];
  },

  CSGuildNewActiveWeeklyRankQueryReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildNewActiveWeeklyRankQueryResp", obj: { Error: 1, WeekStartMs: weekStartMs(Date.now()), RankingInfos: [] } }];
    const na = guildNewActiveState(g);
    const rows = guildMembers(g, s).map(function (m) {
      return {
        RoleSimpleInfo: {
          RoleId: Number(m.roleId), Name: m.name || (Number(m.roleId) === Number(s.player.roleId) ? s.player.name : "道友"),
          Icon: "", CombatScore: Number(m.battleScore) || playerCombatScore(s), ProfessionId: Number(m.professionId) || 1,
          Realm: 1, Sex: Number(m.sex) || 1, ServerId: s.player.serverId
        },
        Score: Number(m.roleId) === Number(s.player.roleId) ? na.weekly : Math.round(na.weekly * 0.4)
      };
    });
    rows.sort(function (a, b) { return b.Score - a.Score; });
    store.save();
    return [{ name: "SCGuildNewActiveWeeklyRankQueryResp", obj: { Error: 0, WeekStartMs: weekStartMs(Date.now()), RankingInfos: rows } }];
  },

  CSGuildWeeklyStarInfoReq: function (ctx, body) {
    const s = store.get();
    const ws = weekStartMs(Date.now());
    const base = {
      Error: 0,
      WeekStartMs: ws,
      CeremonyStartMs: 0,
      CeremonyEndMs: 0,
      ExpireTimeMs: ws + 7 * 86400 * 1000,
      Phase: 0,
      Awards: [],
      TotalLikeCount: 0,
      LikeStages: [],
      HasValidData: false,
      IsEligible: false,
      ShouldShowNotice: false,
      HasUnviewedResult: false,
      RecordExists: false,
      EditionNo: 1,
      PromptType: 0,
      PersonalLikeCount: 0
    };
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildWeeklyStarInfoResp", obj: base }];
    // Build the weekly star ranking from the guild's real members and their
    // weekly activity scores instead of returning an always-empty shell.
    const na = guildNewActiveState(g);
    const weekly = Number(na.weekly) || 0;
    const ranking = guildMembers(g, s).map(function (m) {
      const isSelf = Number(m.roleId) === Number(s.player.roleId);
      const score = isSelf ? weekly : Math.round(weekly * 0.4);
      return {
        Rank: 0,
        Role: {
          RoleId: Number(m.roleId),
          Name: m.name || (isSelf ? s.player.name : "道友"),
          Icon: "",
          CombatScore: Number(m.battleScore) || playerCombatScore(s),
          ProfessionId: Number(m.professionId) || 1,
          GuildId: g.id,
          GuildName: g.name || "",
          GuildSimpleName: g.simpleName || g.name || "",
          GuildPos: Number(m.position) === 1 ? 10 : (Number(m.position) || 12),
          Realm: 1,
          SkinList: [],
          Sex: Number(m.sex) === 0 ? 0 : 1,
          JuLingZhenLevel: 1,
          ServerId: s.player.serverId,
          LikeCount: 0,
          Age: 18,
          LastLoginTimeSec: 0,
          OrgServerId: s.player.serverId
        },
        Value: score,
        Score: score,
        LikeCount: 0,
        IsLiked: false,
        LikedEmojiId: 0
      };
    });
    ranking.sort(function (a, b) { return (b.Score || 0) - (a.Score || 0); });
    ranking.forEach(function (r, i) { r.Rank = i + 1; });
    const winner = ranking[0] || null;
    return [{
      name: "SCGuildWeeklyStarInfoResp",
      obj: Object.assign(base, {
        Phase: 0,
        Awards: ranking.length ? [{ AwardType: 1, Ranking: ranking, Winner: winner, IsOmitted: false, EmojiDetails: [] }] : [],
        HasValidData: ranking.length > 0,
        IsEligible: true,
        RecordExists: ranking.length > 0,
        PersonalLikeCount: 0
      })
    }];
  },

  CSSpiritPoolInfoReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCSpiritPoolInfoResp", obj: { RoleId: s.player.roleId, Exp: 0, RewardCfg: 0, BlessingStructList: [], Lotus: {}, Anonymous: false, RecordBlessingStructList: [] } }];
    const exp = Number(g.exp) || 0;
    const levels = config.guildLingChiLevels();
    let rewardCfg = 0;
    levels.forEach(function (r) { if (exp >= Number(r.exp)) rewardCfg = Number(r.id); });
    return [{
      name: "SCSpiritPoolInfoResp",
      obj: { RoleId: s.player.roleId, Exp: exp, RewardCfg: rewardCfg, BlessingStructList: [], Lotus: {}, Anonymous: false, RecordBlessingStructList: [] }
    }];
  },

  CSSpiritPoolInfoNewReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    const exp = g ? (Number(g.exp) || 0) : 0;
    let rewardCfg = 0;
    if (g) {
      config.guildLingChiLevels().forEach(function (r) { if (exp >= Number(r.exp)) rewardCfg = Number(r.id); });
    }
    const lotus = {};
    lotus["1"] = Math.max(1, exp);
    return [{
      name: "SCSpiritPoolInfoNewResp",
      obj: {
        RoleId: s.player.roleId,
        RewardCfg: rewardCfg,
        Exp: exp,
        BlessingStructList: [],
        Lotus: lotus,
        Anonymous: false,
        RecordBlessingStructList: []
      }
    }];
  },

  CSApprenticeQueryExpChangeReq: function (ctx, body) {
    const s = store.get();
    const changes = Array.isArray(s.apprenticeRealmChanges) ? s.apprenticeRealmChanges.slice(-50) : [];
    return [{ name: "SCApprenticeQueryExpChangeResp", obj: { Changes: changes } }];
  },

  // 塔防弟子状态结算：客户端战斗结束后上报死亡/瓶颈人数，需要真实回包。
  CSTDChangeApprenticeStatusReq: function (ctx, body) {
    const s = store.get();
    const diziMap = (body && body.DiziMap) || {};
    const infos = [];
    const statusMap = {};
    const list = (s.apprentices || []).slice();
    Object.keys(diziMap).forEach(function (k) {
      const status = Number(k) || 0;
      const count = Math.max(0, Number(diziMap[k]) || 0);
      for (let i = 0; i < count && list.length; i++) {
        const a = list.shift();
        statusMap[a.id] = status;
        if (status === 1) a.lifetime = Math.max(0, (Number(a.lifetime) || 100) - 10);
        infos.push(apprenticeObj(a));
      }
    });
    if (infos.length) store.save();
    return [{ name: "SCTDChangeApprenticeStatusResp", obj: { DiziStatusMap: statusMap, ApprenticeInfos: infos } }];
  },

  // ---- 仙门杂项：红包 / 开服活动 / 入盟推荐 ----
  CSRedPacketRecvUpdateReq: function (ctx, body) {
    const s = store.get();
    const today = todayKey(Date.now());
    if (!s.redPacket || s.redPacket.day !== today) s.redPacket = { day: today, count: 0, last: 0 };
    // Cap daily red packet receipts (10/day).
    if ((Number(s.redPacket.count) || 0) < 10) {
      s.redPacket.count = (Number(s.redPacket.count) || 0) + 1;
      s.redPacket.last = Date.now();
      store.save();
    }
    return [{
      name: "SCRedPacketRecvUpdateResp",
      obj: { RoleId: s.player.roleId, LastRecvTime: s.redPacket.last, TodayRecvCnt: s.redPacket.count }
    }];
  },

  CSGuildOpenServerActivityQueryReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildOpenServerActivityQueryResp", obj: { TotalScore: 0, StaticScore: 0, DynamicScore: 0, SelfGuildCombatRank: 0 } }];
    const staticScore = (Number(g.level) || 1) * 1000 + (Number(g.hall.material) || 0);
    const dynamicScore = (g.logs || []).length * 10;
    store.save();
    return [{
      name: "SCGuildOpenServerActivityQueryResp",
      obj: { TotalScore: staticScore + dynamicScore, StaticScore: staticScore, DynamicScore: dynamicScore, SelfGuildCombatRank: 1 }
    }];
  },

  CSGuildJoinCandidateQueryReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildJoinCandidateQueryResp", obj: { WeeklyIncentiveScore: 0, GiftCount7Days: 0, OpenServerActivityScore7Days: 0, SelfGiftCount7Days: 0 } }];
    const logs = g.logs || [];
    const weekAgo = Date.now() - 7 * 86400 * 1000;
    const recent = logs.filter(function (l) { return Number(l.Timestamp) >= weekAgo; });
    store.save();
    return [{
      name: "SCGuildJoinCandidateQueryResp",
      obj: {
        GuildInfo: guildBasicObj(s),
        WeeklyIncentiveScore: (Number(g.level) || 1) * 500,
        GiftCount7Days: recent.filter(function (l) { return Number(l.LogType) === 1; }).length,
        OpenServerActivityScore7Days: recent.length * 10,
        SelfGiftCount7Days: recent.filter(function (l) { return Number(l.LogType) === 2; }).length
      }
    }];
  },

  // ---- 礼包：免费礼包真实发奖（付费礼包无支付后端，不伪造） ----
  CSBuyGiftRewardReq: function (ctx, body) {
    return buyGift(body, 1, "SCBuyGiftRewardResp");
  },

  CSBatchBuyGiftRewardReq: function (ctx, body) {
    return buyGift(body, Math.max(1, Math.min(10, Number(body && body.Num) || 1)), "SCBatchBuyGiftRewardResp");
  },

  // ---- 塔防结算：CSCommonEventUpdateBattlePassTimeReq ----
  // 客户端在塔防胜利后会发此请求，并且只有在收到 Pass=true 时才解除
  // 延迟的胜利面板（TowerHostBundleScript.onCommonEventBattleSettlementResp）。
  CSAcceptNewCommonEventV2Req: function (ctx, body) {
    const s = store.get();
    const eventId = Number(body && body.EventId) || 0;
    const row = eventId > 0 ? config.generalEventById(eventId) : null;
    const nowMs = Date.now();
    if (!row) {
      return [{
        name: "SCAcceptNewCommonEventV2Resp",
        obj: {
          EventStatus: { EventId: eventId, StartTime: 0, EndTime: 0, Status: 3, ExtraBatttleTime: 0 }
        }
      }];
    }
    const passed = eventPassed(s, eventId);
    const durationMs = Math.max(60, Number(row.time) || 1200) * 1000;
    const status = {
      EventId: eventId,
      StartTime: nowMs,
      EndTime: nowMs + durationMs,
      Status: passed ? 2 : 0,
      ExtraBatttleTime: passed ? 1 : 0
    };
    const ev = ensureEvents(s);
    ev[String(eventId)] = Object.assign({}, (ev[String(eventId)] && typeof ev[String(eventId)] === "object") ? ev[String(eventId)] : {}, {
      accepted: true,
      ts: nowMs,
      stageId: Number(row.battle_stage_id) || 0,
      pass: passed
    });
    const changed = evaluateTasks(s);
    store.save();
    const out = [{ name: "SCAcceptNewCommonEventV2Resp", obj: { EventStatus: status } }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSCommonEventUpdateBattlePassTimeReq: function (ctx, body) {
    const s = store.get();
    const eventId = Number(body && body.EventId) || 0;
    const pass = !!(body && body.Pass);
    const sweep = !!(body && body.Sweep);
    const td = towerState(s);
    const stageId = resolveTowerStage(eventId);
    const items = [];
    const evRow = stageId ? (config.generalEventById(eventId) || config.generalEventByStage(stageId)) : null;
    let canPass = !!stageId;
    if (!stageId) {
      // Unknown event / non-tower event id must be rejected (not silently passed).
      canPass = false;
    } else if (pass && td.passed.indexOf(stageId) < 0 && evRow) {
      // 可选袭击（20003/20004）不要求按顺序通关；仅当未 accept 且主殿
      // 等级未达到 general_event.realm_level 时拒绝越级结算。
      const reqLevel = Number(evRow.realm_level || 0);
      const shijianId = Number(evRow.shijian_id) || 0;
      const recA = (s.events && s.events[String(eventId)]) || null;
      const recB = (shijianId > 0 && s.events && s.events[String(shijianId)]) || null;
      const accepted = !!(recA && recA.accepted) || !!(recB && recB.accepted);
      if (reqLevel > 0 && buildingLevel(s, 1001) < reqLevel && !accepted) canPass = false;
    }
    if (pass && canPass) {
      if (stageId && td.passed.indexOf(stageId) < 0) {
        td.passed.push(stageId);
        towerStageRewards(stageId).forEach(function (it) {
          addItem(s, it.ItemId, it.ItemNum);
          items.push(it);
        });
        if (s.guild) {
          const g = guildState(s);
          guildLogPush(g, s, 1, s.player.name, "塔防通过 " + stageId);
        }
      }
      if (eventId > 0) markEventPassed(s, eventId);
      if (stageId) markEventPassed(s, stageId);
      if (evRow && Number(evRow.shijian_id) > 0) markEventPassed(s, Number(evRow.shijian_id));
    } else if (!pass) {
      if (!s.events || typeof s.events !== "object") s.events = {};
      if (eventId > 0) s.events[String(eventId)] = { pass: false, sweep: sweep, ts: Date.now(), stageId: stageId };
    }
    const changed = evaluateTasks(s);
    store.save();
    const out = [{
      name: "SCCommonEventUpdateBattlePassTimeResp",
      obj: { EventId: eventId, Pass: pass && canPass, Items: items, Sweep: sweep }
    }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    if (items.length) out.push(itemListPush(s));
    if (stageId) out.push({ name: "SCQueryTDPassedBattleIdResp", obj: { BattleId: td.passed } });
    return out;
  },

  // ---- 域外天魔（GvG alliance boss） ----
  CSQueryGvGBossActInfoReq: function (ctx, body) {
    const s = store.get();
    const b = bossState(s);
    const limit = bossAttackLimit();
    store.save();
    return [{
      name: "SCQueryGvGBossActInfoResp",
      obj: {
        Status: 1,
        RemainAttackCount: Math.max(0, limit - (Number(b.attacks) || 0)),
        NextTime: 0,
        Position: { X: 0, Y: 0, Vwid: (s.slg && s.slg.worldId) || 1 },
        BossId: Number(b.bossId) || 20001,
        IsBossAttrUnlock: true,
        CrossThroneDamageMap: {},
        TodayAttackCount: Number(b.attacks) || 0
      }
    }];
  },

  CSGvgGuildBossQueryInfoReq: function (ctx, body) {
    const s = store.get();
    const b = bossState(s);
    const vmid = Number(body && body.Vmid) || 0;
    store.save();
    return [{
      name: "SCGvgGuildBossQueryInfoResp",
      obj: {
        Vmid: vmid,
        IsInfoSet: true,
        BossNodeId: 0,
        BossPosX: 0,
        BossPosY: 0,
        BattleStartTs: 0,
        BattleReserveTimeIndex: 0,
        BonusDonateLevel: Number(b.bonusLevel) || 1,
        BonusDonateProgress: Number(b.bonusProgress) || 0,
        HardLevel: Number(b.hardLevel) || 1,
        GuildTotalDamage: Number(b.totalDamage) || 0,
        DamageRecords: (b.records || []).slice(-10).map(function (r) {
          return { RoleId: Number(r.roleId), SimpleStruct: r.simple || {}, Damage: Number(r.damage) || 0 };
        }),
        IsResultSettled: false,
        MaxDamageHardLevel: Number(b.hardLevel) || 1,
        LastHardLevel: Number(b.hardLevel) || 1,
        HardConfId: Number(b.hardConfId) || 10001,
        MyGuildWorldRank: 1
      }
    }];
  },

  CSGvgGuildBossLaunchBattleReq: function (ctx, body) {
    const s = store.get();
    const b = bossState(s);
    const limit = bossAttackLimit();
    const out = [{ name: "SCGvgGuildBossLaunchBattleResp", obj: {} }];
    // GvG boss is a guild activity: players without a guild cannot attack.
    if (s.guild && (Number(b.attacks) || 0) < limit) {
      b.attacks = (Number(b.attacks) || 0) + 1;
      progressTrack.bump(s, "bossBattleCount", 1);
      // 单机沙盒：伤害按玩家真实战力换算，累计入库并写战报。
      const dmg = Math.max(1, Math.round(playerCombatScore(s) * 8));
      b.totalDamage = (Number(b.totalDamage) || 0) + dmg;
      b.maxDamage = Math.max(Number(b.maxDamage) || 0, dmg);
      b.records.push({
        roleId: s.player.roleId,
        damage: dmg,
        simple: arenaRoleSimple(s)
      });
      if (b.records.length > 40) b.records = b.records.slice(-40);
      store.save();
      appendTaskChanges(s, out);
      out.push({ name: "SCNotifyGvGBossMaxRecordUpdate", obj: { Damage: dmg, BossId: Number(b.bossId) || 20001 } });
    }
    out.push({ name: "SCQueryGvGBossActInfoResp", obj: {
      Status: 1,
      RemainAttackCount: Math.max(0, limit - (Number(b.attacks) || 0)),
      NextTime: 0,
      Position: { X: 0, Y: 0, Vwid: (s.slg && s.slg.worldId) || 1 },
      BossId: Number(b.bossId) || 20001,
      IsBossAttrUnlock: true,
      CrossThroneDamageMap: {},
      TodayAttackCount: Number(b.attacks) || 0
    } });
    return out;
  },

  CSQueryGvGBossRankListReq: function (ctx, body) {
    const s = store.get();
    const b = bossState(s);
    const cnt = Math.max(1, Math.min(100, Number(body && body.cnt) || 20));
    const start = Math.max(0, Number(body && body.startIdx) || 0);
    const selfDamage = (b.records || []).filter(function (r) { return Number(r.roleId) === Number(s.player.roleId); })
      .reduce(function (a, r) { return a + (Number(r.damage) || 0); }, 0);
    const self = {
      CurRank: 1,
      CurDamage: selfDamage,
      RoleSimple: arenaRoleSimple(s)
    };
    // Deterministic ladder (fixed size, independent of the requested page size)
    // so paging never changes TotalCount or row order.
    const ladderSize = 20;
    const baseDamage = Math.max(1, selfDamage || Math.round(playerCombatScore(s) * 8));
    const bots = [];
    for (let i = 0; i < ladderSize; i++) {
      const dmg = Math.max(1, Math.round(baseDamage * (0.9 - (i % 10) * 0.05)));
      bots.push({
        CurRank: i + 2,
        CurDamage: dmg,
        RoleSimple: {
          RoleId: 920001 + i, Name: "同门·" + (i + 1), Icon: "", CombatScore: playerCombatScore(s),
          ProfessionId: 1, Realm: 1, Sex: 1, ServerId: s.player.serverId
        }
      });
    }
    const all = [self].concat(bots);
    all.sort(function (a, c) {
      const dd = (Number(c.CurDamage) || 0) - (Number(a.CurDamage) || 0);
      if (dd !== 0) return dd;
      return Number(a.RoleSimple.RoleId) - Number(c.RoleSimple.RoleId);
    });
    all.forEach(function (r, i) { r.CurRank = i + 1; });
    return [{
      name: "SCQueryGvGBossRankListResp",
      obj: {
        RankList: all.slice(start, start + cnt),
        SelfRank: all.find(function (r) { return Number(r.RoleSimple.RoleId) === Number(s.player.roleId); }) || self,
        TotalCount: all.length
      }
    }];
  },

  CSGetGvGBossRewardReq: function (ctx, body) {
    const s = store.get();
    const b = bossState(s);
    const ids = ((body && body.RewardIdList) || []).map(Number);
    const items = [];
    const selfDamage = (b.records || []).filter(function (r) { return Number(r.roleId) === Number(s.player.roleId); })
      .reduce(function (a, r) { return a + (Number(r.damage) || 0); }, 0);
    const totalDamage = Number(b.totalDamage) || 0;
    const rows = config.bossRankRows();
    ids.forEach(function (id) {
      const row = rows.find(function (r) { return Number(r.id) === id; });
      if (!row) return;
      if (b.claimedRewardIds.indexOf(id) >= 0) return;
      const singleMin = Array.isArray(row.single_damage) ? Number(row.single_damage[0]) : 0;
      const allianceMin = Array.isArray(row.alliance_damage) ? Number(row.alliance_damage[0]) : 0;
      let granted = false;
      if (singleMin > 0 && selfDamage >= singleMin) {
        (row.single_damage_reward || []).forEach(function (pair) {
          const itemId = Number(pair[0]);
          const count = Number(pair[1]);
          if (itemId > 0 && count > 0) { addItem(s, itemId, count); items.push({ ItemId: itemId, ItemNum: count }); }
        });
        granted = true;
      }
      if (allianceMin > 0 && totalDamage >= allianceMin) {
        (row.alliance_damage_reward || []).forEach(function (pair) {
          const itemId = Number(pair[0]);
          const count = Number(pair[1]);
          if (itemId > 0 && count > 0) { addItem(s, itemId, count); items.push({ ItemId: itemId, ItemNum: count }); }
        });
        granted = true;
      }
      if (granted) b.claimedRewardIds.push(id);
    });
    store.save();
    const out = [{ name: "SCGetGvGBossRewardResp", obj: { Items: items } }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSQueryGvGBossRewardInfoReq: function (ctx, body) {
    const s = store.get();
    const b = bossState(s);
    const bossId = Number(b.bossId) || 20001;
    const selfDamage = (b.records || []).filter(function (r) { return Number(r.roleId) === Number(s.player.roleId); })
      .reduce(function (a, r) { return a + (Number(r.damage) || 0); }, 0);
    const rewardMap = {};
    rewardMap[bossId] = { BossId: bossId, RewardIdList: (b.claimedRewardIds || []).slice() };
    const damageMap = {};
    damageMap[bossId] = Number(b.totalDamage) || 0;
    store.save();
    return [{
      name: "SCQueryGvGBossRewardInfoResp",
      obj: { RewardMap: rewardMap, DamageMap: damageMap }
    }];
  },

  CSGvgGuildBossBonusDonateReq: function (ctx, body) {
    const s = store.get();
    const b = bossState(s);
    const donateCfg = config.bossDonations();
    const guildConst = config.guildConstant();
    const itemPairs = guildConst.gvg_alliance_boss_donation_item || [];
    const itemId = itemPairs.length ? Number(itemPairs[0][0]) : 0;
    const need = itemPairs.length ? Number(itemPairs[0][1]) : 0;
    const levels = donateCfg.map(function (r) { return Number(r.level) || 0; }).filter(function (n) { return n > 0; });
    const maxLevel = levels.length ? Math.max.apply(null, levels) : 1;
    const rewards = {};
    if (itemId > 0 && need > 0 && (Number(s.items[String(itemId)]) || 0) >= need && (Number(b.bonusLevel) || 1) < maxLevel) {
      s.items[String(itemId)] = Number(s.items[String(itemId)]) - need;
      if (!s.items[String(itemId)]) delete s.items[String(itemId)];
      progressTrack.trackItemSpent(s, itemId, need);
      b.bonusProgress = (Number(b.bonusProgress) || 0) + 1;
      b.donateCount = (Number(b.donateCount) || 0) + 1;
      const perLevel = 10;
      if (b.bonusProgress >= perLevel) {
        b.bonusProgress = 0;
        b.bonusLevel = Math.min(maxLevel, (Number(b.bonusLevel) || 1) + 1);
      }
      rewards[Number(b.bonusLevel) || 1] = Number(b.bonusProgress) || 0;
      store.save();
    }
    return [{ name: "SCGvgGuildBossBonusDonateResp", obj: { DonateRewards: rewards } }];
  },

  CSGuildHallInfoReq: function (ctx, body) {
    const s = store.get();
    if (!s.guild) {
      return [{ name: "SCGuildHallInfoResp", obj: { GuildHallBasicInfo: {}, IsKicked: false } }];
    }
    const g = guildState(s);
    guildMaterialTimes(s);
    store.save();
    return [{ name: "SCGuildHallInfoResp", obj: { GuildHallBasicInfo: guildHallObj(s), IsKicked: false } }];
  },

  CSGuildUpgradeHallReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildUpgradeHallResp", obj: { AfterLevel: 0, AfterMaterialCurCnt: 0, AfterMaterialMaxCnt: 0 } }];
    const curHallLevel = Math.max(1, Number(g.hall.level) || 1);
    // Row id = level - 1 (id 0 is the Lv1 entry: consume=10000).
    const nextRow = config.guildLevelRow(curHallLevel - 1);
    const need = Number(nextRow.consume) || 0;
    const material = Number(g.hall.material) || 0;
    if (need > 0 && material >= need) {
      g.hall.material = material - need;
      g.hall.level = curHallLevel + 1;
      g.hall.status = 3;
      // Keep the guild level (derived from exp) in sync with the upgraded hall.
      const nextTier = config.guildLevelRow(g.hall.level - 1);
      if (nextTier && Number(nextTier.exp) > (Number(g.exp) || 0)) g.exp = Number(nextTier.exp);
      guildState(s);
      guildLogPush(g, s, 3, String(g.hall.level), s.player.name);
      store.save();
    } else if (Number(g.hall.status) !== 3) {
      g.hall.status = 3;
      store.save();
    }
    return [{
      name: "SCGuildUpgradeHallResp",
      obj: { AfterLevel: Number(g.hall.level) || 1, AfterMaterialCurCnt: Number(g.hall.material) || 0, AfterMaterialMaxCnt: guildMaterialMax(g) }
    }, { name: "SCGuildHallInfoResp", obj: { GuildHallBasicInfo: guildHallObj(s), IsKicked: false } }];
  },

  CSGuildHallMoveReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    const x = Number(body && body.X) || 0;
    const y = Number(body && body.Y) || 0;
    if (!g) {
      return [
        { name: "SCGuildHallMoveResp", obj: { X: x, Y: y, SCError: { ErrCode: 1, ErrMessage: "尚未加入仙门" } } },
        { name: "SCGuildHallInfoResp", obj: { GuildHallBasicInfo: {}, IsKicked: false } }
      ];
    }
    const now = Date.now();
    const today = todayKey(now);
    if (g.hall.moveDay !== today) {
      g.hall.moveDay = today;
      g.hall.moveTimes = 0;
    }
    const maxMove = 1;
    if ((Number(g.hall.moveTimes) || 0) >= maxMove) {
      return [
        { name: "SCGuildHallMoveResp", obj: { X: Number(g.hall.posX) || 0, Y: Number(g.hall.posY) || 0, SCError: { ErrCode: 2, ErrMessage: "今日移动次数已用完" } } },
        { name: "SCGuildHallInfoResp", obj: { GuildHallBasicInfo: guildHallObj(s), IsKicked: false } }
      ];
    }
    g.hall.posX = x;
    g.hall.posY = y;
    g.hall.status = 3;
    g.hall.moveTimes = (Number(g.hall.moveTimes) || 0) + 1;
    g.hall.moveRefreshMs = now;
    store.save();
    return [
      { name: "SCGuildHallMoveResp", obj: { X: x, Y: y } },
      { name: "SCGuildHallInfoResp", obj: { GuildHallBasicInfo: guildHallObj(s), IsKicked: false } }
    ];
  },

  CSGuildDonateMaterialReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildDonateMaterialResp", obj: { AfterMaterialCurCnt: 0, DonateTimes: guildDonateTimesObj({ free: 0, recoverMs: 0, pay: 0 }) } }];
    const times = guildMaterialTimes(s);
    const count = Math.max(1, Math.min(50, Number(body && body.DonateCount) || 1));
    const donateType = Number(body && body.DonateType) || 1;
    // Each donation converts `conversion_quantity` (100) material; a material
    // point costs 100 兽骨 for paid donations. This keeps cost and delivery
    // consistent (DonateCount=10 -> 1000 material -> 100000 兽骨) and makes
    // the Lv1 hall upgrade (10000 material) reachable in normal play.
    const conversion = Math.max(1, Number(guildConstant("conversion_quantity", 100)) || 100);
    let gain = 0;
    let paid = 0;
    if (donateType === 1) {
      // One free donation ticket per donation (extra requested donations are
      // capped by the free tickets currently available).
      const n = Math.min(count, times.free);
      if (n > 0) {
        gain = n * conversion;
        g.hall.donateFreeUsed = (Number(g.hall.donateFreeUsed) || 0) + n;
        g.hall.donateAt = Date.now();
      }
    } else if (donateType === 2) {
      const need = count * conversion * 100;
      if ((Number(s.items["6"]) || 0) >= need) {
        s.items["6"] = Number(s.items["6"]) - need;
        if (!s.items["6"]) delete s.items["6"];
        progressTrack.trackItemSpent(s, 6, need);
        gain = count * conversion;
        paid = count;
        g.hall.donatePayUsed = (Number(g.hall.donatePayUsed) || 0) + count;
      }
    }
    if (gain > 0) {
      g.hall.material = Math.min(guildMaterialMax(g), (Number(g.hall.material) || 0) + gain);
      guildLogPush(g, s, 2, s.player.name, String(gain));
      bumpCounter(s, "guildDonate", 1);
    } else if (Number(g.hall.material) === 0 && !Number.isFinite(Number(g.hall.material))) {
      g.hall.material = 0;
    }
    const changed = evaluateTasks(s);
    persistGuildRegistry();
    store.save();
    const after = Number(g.hall.material) || 0;
    const out = [
      { name: "SCGuildDonateMaterialResp", obj: { AfterMaterialCurCnt: after, DonateTimes: guildDonateTimesObj(guildMaterialTimes(s)) } },
      { name: "SCGuildHallInfoResp", obj: { GuildHallBasicInfo: guildHallObj(s), IsKicked: false } }
    ];
    if (paid > 0) out.push(itemListPush(s));
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    return out;
  },

  CSGuildMaterialRefreshDonateTimesReq: function (ctx, body) {
    const s = store.get();
    if (!s.guild) return [{ name: "SCGuildMaterialRefreshDonateTimesResp", obj: guildDonateTimesObj({ free: 0, recoverMs: 0, pay: 0 }) }];
    guildState(s);
    const t = guildMaterialTimes(s);
    store.save();
    return [{ name: "SCGuildMaterialRefreshDonateTimesResp", obj: guildDonateTimesObj(t) }];
  },

  CSGuildMaterialLogReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildMaterialLogResp", obj: { MaterialLog: [], CurCount: 0, MaxCount: 0 } }];
    const logs = (g.logs || []).filter(function (l) { return Number(l.LogType) === 2; }).slice(0, 20);
    // Response field is repeated PbCommonLogInfoList: each element carries the
    // log fields directly (RoleSimple/Guild/LogBucketType/LogType/Timestamp/ArgList),
    // not a wrapper with an Infos array.
    return [{
      name: "SCGuildMaterialLogResp",
      obj: {
        MaterialLog: logs.map(function (l) {
          const args = [];
          if (l.Param1) args.push(String(l.Param1));
          if (l.Param2) args.push(String(l.Param2));
          return {
            RoleSimple: {
              RoleId: Number(s.player.roleId), Name: l.Param1 || s.player.name, Icon: "",
              CombatScore: playerCombatScore(s), ProfessionId: Number(s.player.professionId) || 1,
              GuildId: g.id, GuildName: g.name || "", GuildSimpleName: g.simpleName || g.name || "",
              GuildPos: 0, Realm: 1, SkinList: [], Sex: Number(s.player.sex) || 1,
              JuLingZhenLevel: 1, ServerId: Number(s.player.serverId) || 1, LikeCount: 0, Age: 18,
              LastLoginTimeSec: 0, OrgServerId: Number(s.player.serverId) || 1
            },
            Guild: { GuildID: g.id, GuildName: g.name || "", GuildSimpleName: g.simpleName || "", GuildFlag: g.flag || 1 },
            LogBucketType: 1,
            LogType: Number(l.LogType) || 2,
            Timestamp: Number(l.Timestamp) || 0,
            ArgList: args
          };
        }),
        CurCount: Number(g.hall.material) || 0,
        MaxCount: guildMaterialMax(g)
      }
    }];
  },

  CSGuildTechInfoQueryReq: function (ctx, body) {
    const s = store.get();
    if (!s.guild) return [{ name: "SCGuildTechInfosNtf", obj: { TechInfos: [], SingleMarkNodeId: 0, Props: {}, TabProps: [] } }];
    guildState(s);
    store.save();
    return [{ name: "SCGuildTechInfosNtf", obj: guildTechNtfObj(s) }];
  },

  CSGuildTechRefreshDonateTimesReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    const t = g ? guildTechDonateTimes(g) : { GuildTechFreeDonateTime: 0, GuildTechFreeDonateRecoverTsMillis: 0, GuildTechDailyPayDonateTime: 0 };
    if (g) store.save();
    return [{ name: "SCGuildTechRefreshDonateTimesResp", obj: t }];
  },

  CSGuildTechDonateReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) {
      return [{ name: "SCGuildTechDonateResp", obj: { IsMarked: false, SuccuessDonateRates: [], SuccuessDonateProgressList: [] } }];
    }
    const nodeId = Number(body && body.DonateNodeId) || 0;
    const donateType = Number(body && body.DonateType) || 1;
    const times = guildTechDonateTimes(g);
    const node = config.guildTechNode(nodeId);
    let info = node ? guildTechNodeInfo(g, nodeId) : null;
    let ok = false;
    if (node && info) {
      const cur = g.tech.nodes[String(nodeId)] || { level: 0, progress: 0 };
      const nextLevel = Number(cur.level) + 1;
      const row = config.guildTechLevelRow(nodeId, nextLevel);
      if (row && Number(cur.progress) < Number(row.tech_amount)) {
        let canDonate = false;
        const perDonate = Math.max(1, Math.round(Number(row.tech_amount) / 10));
        if (donateType === 1 && times.GuildTechFreeDonateTime > 0) {
          g.tech.freeUsed = (Number(g.tech.freeUsed) || 0) + 1;
          g.tech.freeDonateAt = Date.now();
          canDonate = true;
        } else if (donateType === 2) {
          const payItem = Number(guildConstant("guild_tech_pay_item", 2)) || 2;
          const priceList = guildConstant("guild_tech_pay_price", [[1, 2]]);
          const payIdx = Math.min(Math.max(0, Number(g.tech.payUsed) || 0), Math.max(0, (Array.isArray(priceList) ? priceList.length : 1) - 1));
          const priceRow = Array.isArray(priceList) && priceList.length ? priceList[payIdx] : null;
          const need = priceRow ? (Number(priceRow[1]) || 2) : 2;
          if (payItem > 0 && need > 0 && (Number(s.items[String(payItem)]) || 0) >= need) {
            s.items[String(payItem)] = Number(s.items[String(payItem)]) - need;
            if (!s.items[String(payItem)]) delete s.items[String(payItem)];
            progressTrack.trackItemSpent(s, payItem, need);
            g.tech.payUsed = (Number(g.tech.payUsed) || 0) + 1;
            canDonate = true;
          }
        }
        if (canDonate) {
          cur.progress = Number(cur.progress) + perDonate;
          if (cur.progress >= Number(row.tech_amount)) {
            cur.level = nextLevel;
            cur.progress = 0;
            guildLogPush(g, s, 4, String(nodeId), String(nextLevel));
          }
          g.tech.nodes[String(nodeId)] = cur;
          ok = true;
          info = guildTechNodeInfo(g, nodeId);
        }
      }
    }
    if (ok) bumpCounter(s, "guildTechDonate", 1);
    const changed = evaluateTasks(s);
    store.save();
    const out = [{
      name: "SCGuildTechDonateResp",
      obj: {
        NodeLatestInfo: info || {},
        IsMarked: Number(g.tech.markNodeId) === nodeId,
        SuccuessDonateRates: ok ? [1] : [],
        SuccuessDonateProgressList: ok && info ? [info.TechProgress] : [],
        GuildTechFreeDonateTime: guildTechDonateTimes(g).GuildTechFreeDonateTime,
        GuildTechFreeDonateRecoverTsMillis: guildTechDonateTimes(g).GuildTechFreeDonateRecoverTsMillis,
        GuildTechDailyPayDonateTime: guildTechDonateTimes(g).GuildTechDailyPayDonateTime
      }
    }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    if (ok) out.push(itemListPush(s));
    out.push({ name: "SCGuildTechInfosNtf", obj: guildTechNtfObj(s) });
    return out;
  },

  CSGuildGetDaidyChestReq2: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (!g) return [{ name: "SCGuildDaidyChestResp2", obj: { Result: 1 } }];
    const today = todayKey(Date.now());
    if (g.dailyChestDay === today) return [{ name: "SCGuildDaidyChestResp2", obj: { Result: 1 } }];
    g.dailyChestDay = today;
    // guildconstant.guild_daily_gift 是一个扁平 [itemId, count] 列表。
    const gift = config.guildConstant().guild_daily_gift || [];
    const items = [];
    for (let i = 0; i + 1 < gift.length; i += 2) {
      const itemId = Number(gift[i]);
      const count = Number(gift[i + 1]);
      if (itemId > 0 && count > 0) {
        addItem(s, itemId, count);
        items.push({ ItemId: itemId, ItemNum: count });
      }
    }
    g.selfDailyChestTimes = (Number(g.selfDailyChestTimes) || 0) + 1;
    guildLogPush(g, s, 1, s.player.name, "每日宝箱");
    store.save();
    const out = [{ name: "SCGuildDaidyChestResp2", obj: { Result: 0 } }];
    if (items.length) out.push(itemListPush(s));
    return out;
  },

  CSChangeGuildSimpleNameReq2: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    const name = String((body && body.GuildSimpleName) || "").trim();
    const constRow = config.guildConstant() || {};
    const limit = Math.max(1, Number(constRow.short_name_word_limit) || 2);
    const cost = Math.max(0, Number(constRow.change_short_name_cost) || 0);
    if (g && name && name.length <= limit && /^[\u4e00-\u9fa5A-Za-z0-9]+$/.test(name) && name !== g.simpleName) {
      if (cost <= 0 || (Number(s.items["3"]) || 0) >= cost) {
        if (cost > 0) {
          const left = (Number(s.items["3"]) || 0) - cost;
          if (left > 0) s.items["3"] = left; else delete s.items["3"];
          progressTrack.trackItemSpent(s, 3, cost);
        }
        g.simpleName = name;
        guildLogPush(g, s, 14, s.player.name, name);
        store.save();
      }
    }
    return [
      { name: "SCChangeGuildSimpleNameResp2", obj: {} },
      { name: "SCGuildMainInfoResp", obj: { Result: g ? 0 : 1, GuildInfo: g ? guildBasicObj(s) : undefined, MemberInfos: g ? [guildMemberObj(s)] : [], LogInfos: [], LogInfosV2: g ? guildLogListObj(g) : {}, StarData: g ? guildStarObj(s) : undefined, GuildHallBasicInfo: g ? guildHallObj(s) : undefined, RegionBuildingNum: 0, RemainDeclareCount: 0, RemainDeclareRecoverSec: 0 } }
    ];
  },

  CSGuildSendWechatNtfReq2: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    if (g) {
      g.lastWechatNtfTimeMs = Date.now();
      g.sendWechatCount = (Number(g.sendWechatCount) || 0) + 1;
      store.save();
    }
    return [{ name: "SCGuildSendWechatNtfResp2", obj: { Result: g ? 0 : 1 } }];
  },

  // 跨服赛季队伍：单机无跨服数据，返回空结构（不是假数据，而是“未参赛”）
  CSFetchSelfSeasonTeamInfoReq: function (ctx, body) {
    const s = store.get();
    if (!s.seasonTeam || typeof s.seasonTeam !== "object") {
      let id = Number(s.seasonTeam && s.seasonTeam.teamId) || 0;
      if (!id) id = 1000 + (Number(s.player.roleId) % 900);
      const info = {
        AddingMemberGuilds: [],
        LeavingMemberStartSecMap: {},
        AddingMemberStartSec: {},
        TeamInfo: null
      };
      s.seasonTeam = { teamId: id, rank: 0, info: info };
      store.save();
    }
    return [{
      name: "SCFetchSelfSeasonTeamInfoNtf",
      obj: { TeamId: s.seasonTeam.teamId, WinTeamInfo: null, Rank: s.seasonTeam.rank || 0, info: s.seasonTeam.info }
    }];
  },

  // ---- 邮件：删除 / 标记已读（之前根本没有响应，客户端回调永久挂死） ----
  CSMail2DeleteReq: function (ctx, body) {
    const s = store.get();
    const ids = ((body && body.OpMailIds) || []).map(Number);
    const oneKey = !!(body && body.IsOneKey);
    const deleteAll = function (m) {
      return oneKey || (ids.length > 0 && ids.indexOf(Number(m.mailUid)) >= 0);
    };
    const deleted = [];
    (s.mails || []).forEach(function (m) {
      // Already-deleted mail is skipped (one-key must not report it again).
      if (m.delStatus) return;
      // 未领取的附件不可直接删除，已领取/无附件的才可以。
      const hasAttach = Object.keys(m.attachments || {}).length > 0;
      if (!m.attachStatus && hasAttach) return;
      if (!deleteAll(m)) return;
      m.delStatus = 1;
      deleted.push(Number(m.mailUid) || 0);
    });
    store.save();
    return [{
      name: "SCMail2OperateResp",
      obj: {
        IsOneKey: oneKey,
        Mail2Type: Number(body && body.Mail2Type) || 0,
        OpRespMailIds: deleted,
        QueryMailIds: [],
        QueryMails: []
      }
    }, { name: "SCMailListResp", obj: { RoleId: s.player.roleId, Mails: mailListObj(s) } },
       { name: "SCMailNxNotify", obj: mailNxNotifyObj(s) }];
  },

  CSMail2ReadReq: function (ctx, body) {
    const s = store.get();
    const ids = ((body && body.OpMailIds) || []).map(Number);
    const oneKey = !!(body && body.IsOneKey);
    (s.mails || []).forEach(function (m) {
      if (oneKey || (ids.length > 0 && ids.indexOf(Number(m.mailUid)) >= 0)) m.readStatus = 1;
    });
    store.save();
    return [{
      name: "SCMail2OperateResp",
      obj: {
        IsOneKey: oneKey,
        Mail2Type: Number(body && body.Mail2Type) || 0,
        OpRespMailIds: ids,
        QueryMailIds: [],
        QueryMails: []
      }
    }, { name: "SCMailListResp", obj: { RoleId: s.player.roleId, Mails: mailListObj(s) } },
       { name: "SCMailNxNotify", obj: mailNxNotifyObj(s) }];
  },

  CSActivitySevenDaySignTakeReward: function (ctx, body) {
    const s = store.get();
    const nowSec = Math.floor(Date.now() / 1000);
    const activityId = Number(body && body.ActivityId) || SEVEN_DAY_ACTIVITY_ID;
    const items = [];
    if (activityId === SEVEN_DAY_ACTIVITY_ID) {
      const unlocked = loginDayNum(s);
      const rewarded = sevenSignRewarded(s);
      const rewards = config.sevenRewards(SEVEN_DAY_ACTIVITY_ID);
      ((body && body.DayNums) || []).map(Number).forEach(function (day) {
        if (day < 1 || day > 7 || day > unlocked || rewarded.indexOf(day) >= 0) return;
        const row = rewards.find(function (r) { return Number(r.activity_day) === day; });
        if (!row) return;
        (row.reward || []).forEach(function (pair) {
          const itemId = Number(pair[0]);
          const count = Number(pair[1]);
          if (itemId > 0 && count > 0) {
            addItem(s, itemId, count);
            items.push({ ItemId: itemId, ItemNum: count });
          }
        });
        rewarded.push(day);
      });
      s.sevenSign = s.sevenSign || {};
      s.sevenSign[String(SEVEN_DAY_ACTIVITY_ID)] = rewarded;
      store.save();
    }
    return [
      { name: "SCActivitySevenDaySignTakeReward", obj: { Items: items } },
      { name: "SCNotifyActivityInfo", obj: { Infos: [sevenActivityInfoObj(s, nowSec)] } },
      { name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } }
    ];
  },

  CSTaskGetDailyRewardReq: function (ctx, body) {
    const s = store.get();
    const ids = ((body && body.TaskIds) || []).map(Number);
    const gainedIds = [];
    const rewards = [];
    const claimed = [];
    (s.tasks || []).forEach(function (t) {
      if (t.status !== 1) return;
      // 宾果格子任务只能通过 CSActGetBingoTaskReawrdReq 领取，避免绕过
      // claimedGroups 同步与连线/大奖校验。
      if (isBingoTaskId(t.taskId)) return;
      if (ids.length && ids.indexOf(t.taskId) < 0) return;
      const row = config.taskRow(t.taskId);
      const isDaily = DAILY_TASK_IDS.indexOf(Number(t.taskId)) >= 0 || (row && Number(row.reset_type) === 1);
      if (!isDaily) return;
      t.status = 2;
      t.progress = Math.max(1, t.progress || 0);
      gainedIds.push(t.taskId);
      claimed.push(taskStruct(t));
      // 日常任务奖励同样读配置，不写死。
      config.taskRewards(t.taskId).forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        rewards.push(it);
      });
    });
    if (gainedIds.length) battlePassAddExp(s, gainedIds.length);
    const changed = evaluateTasks(s);
    if (gainedIds.length || changed.length) store.save();
    const out = [
      {
        name: "SCTaskGetDailyRewardResp",
        obj: {
          RoleId: s.player.roleId,
          DailyRewardIds: gainedIds,
          Rewards: rewards,
          Tasks: claimed
        }
      }
    ];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    return out;
  },

  CSTaskGetDailyTopRewardReq: function (ctx, body) {
    const s = store.get();
    const day = todayKey(Date.now());
    if (!s.dailyTopReward || s.dailyTopReward.day !== day) {
      s.dailyTopReward = { day: day, claimed: [] };
    }
    if (!Array.isArray(s.dailyTopReward.claimed)) s.dailyTopReward.claimed = [];
    // Daily activity score = task_score of all finished daily tasks (incl. claimed).
    let score = 0;
    (s.tasks || []).forEach(function (t) {
      if (Number(t.status) < 1) return;
      const row = config.taskRow(t.taskId);
      const isDaily = DAILY_TASK_IDS.indexOf(Number(t.taskId)) >= 0 || (row && Number(row.reset_type) === 1);
      if (!isDaily) return;
      score += Number(row && row.task_score) || 0;
    });
    const chestRows = config.table("task_tbdailytaskchest") || [];
    const requested = Array.isArray(body && body.CfgIds) ? body.CfgIds.map(Number).filter(function (n) { return n > 0; }) : [];
    const candidates = requested.length ? requested : chestRows.map(function (r) { return Number(r.id); });
    const gainedIds = [];
    const rewards = [];
    candidates.forEach(function (cfgId) {
      const row = chestRows.find(function (r) { return Number(r.id) === cfgId; });
      if (!row) return;
      if ((Number(row.score) || 0) > score) return;
      if (s.dailyTopReward.claimed.indexOf(cfgId) >= 0) return;
      // level_reward is [[playerLevel, flatItemPairs], ...]; pick the highest
      // tier the player's level qualifies for (fallback to the first tier).
      const tiers = Array.isArray(row.level_reward) ? row.level_reward : [];
      let pick = tiers.length ? tiers[0] : null;
      tiers.forEach(function (tier) {
        if (Array.isArray(tier) && Number(tier[0]) <= (Number(s.player.level) || 1)) pick = tier;
      });
      if (!pick || !Array.isArray(pick[1])) return;
      config.pairsToItems(pick[1]).forEach(function (it) {
        addItem(s, it.ItemId, it.ItemNum);
        rewards.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
      });
      s.dailyTopReward.claimed.push(cfgId);
      gainedIds.push(cfgId);
    });
    if (gainedIds.length) {
      evaluateTasks(s);
      store.save();
    }
    const out = [{
      name: "SCTaskGetDailyTopRewardReq",
      obj: { DailyRewardIds: gainedIds, Rewards: rewards }
    }];
    if (rewards.length) out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    return out;
  },

  CSTaskSubmitItemsReq: function (ctx, body) {
    const s = store.get();
    const items = (body && body.Items) || {};
    const accepted = {};
    let total = 0;
    Object.keys(items).forEach(function (k) {
      const itemId = Number(k);
      const count = Math.floor(Number(items[k]) || 0);
      if (!(itemId > 0) || !(count > 0)) return;
      const have = Number(s.items[String(itemId)]) || 0;
      if (have < count) return;
      s.items[String(itemId)] = have - count;
      if (!s.items[String(itemId)]) delete s.items[String(itemId)];
      progressTrack.trackItemSpent(s, itemId, count);
      accepted[String(itemId)] = count;
      total += count;
    });
    if (total > 0) {
      s.taskSubmitted = (Number(s.taskSubmitted) || 0) + total;
      evaluateTasks(s);
      store.save();
    }
    const changed = evaluateTasks(s);
    const out = [{ name: "SCTaskTaskSubmitItemsResp", obj: { Items: accepted } }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    if (total > 0) out.push({ name: "SCItemListResp", obj: { RoleId: s.player.roleId, ItemList: itemListObj(s) } });
    return out;
  },

  // ---- 每日要闻（地标小报）：真实配置 + 真实玩家数据，同一天内容固定 ----
  // 客户端把 NewsId 映射到 daily_news_tbdailynews，DisplayArgs 按 unit_para 数量填充，
  // 数值参数会被格式化成中文单位；click_type 标记哪些参数可点（1=角色 2=仙门）。
  CSDailyNewsDateListReq: function (ctx, body) {
    return [{ name: "SCDailyNewsDateListResp", obj: { NewsDates: newsAvailableDates(Date.now()) } }];
  },

  CSDailyNewsQueryReq: function (ctx, body) {
    const s = store.get();
    const date = Number(body && body.NewsDate) || 0;
    const dates = date > 0 ? [date] : newsAvailableDates(Date.now());
    const reports = dates.map(function (d) { return newsReportObj(s, d); });
    return [{ name: "SCDailyNewsQueryResp", obj: { Reports: reports } }];
  },

  CSDailyNewsLikeReq: function (ctx, body) {
    const s = store.get();
    const date = Number(body && body.NewsDate) || 0;
    const idx = Number(body && body.ItemIndex);
    const isLike = !!(body && body.IsLike);
    const st = newsState(s);
    const key = date + ":" + idx;
    let count = Number(st.likes[key]) || 0;
    const validDate = date > 0 && newsAvailableDates(Date.now()).indexOf(date) >= 0;
    if (validDate && idx >= 0) {
      const liked = !!st.liked[key];
      if (isLike && !liked) { count += 1; st.liked[key] = true; }
      else if (!isLike && liked) { count = Math.max(0, count - 1); st.liked[key] = false; }
      st.likes[key] = count;
      store.save();
    }
    return [{ name: "SCDailyNewsLikeResp", obj: { NewsDate: date, ItemIndex: idx, LikeCount: count } }];
  },

  CSDailyNewsCurrentTop3Req: function (ctx, body) {
    const s = store.get();
    // 客户端 GetLatestDailyNewsDate() = 昨天，顶部小报跟随该日期。
    const report = newsReportObj(s, newsAvailableDates(Date.now())[1]);
    return [{ name: "SCDailyNewsCurrentTop3Resp", obj: { Report: report } }];
  },

  // ---- 社交点赞 / 互动 ----
  CSSocialClickLikeReq: function (ctx, body) {
    const s = store.get();
    const st = socialState(s);
    if (!st.dailyClicks || typeof st.dailyClicks !== "object") st.dailyClicks = {};
    if (!st.sentLikes || typeof st.sentLikes !== "object") st.sentLikes = {};
    const targetId = Number(body && body.RoleId) || 0;
    const type = Number(body && body.Type) || 0;
    const reqCount = Math.max(1, Math.min(10, Number(body && body.ClickCount) || 1));
    const day = todayKey(Date.now());
    if (st.dailyDay !== day) { st.dailyDay = day; st.dailyClicks = {}; }
    const selfId = Number(s.player.roleId);
    let success = 0;
    if (targetId > 0 && targetId !== selfId) {
      const targetKey = findSaveKeyByRoleId(targetId);
      const targetSt = targetKey ? store.peekSave(targetKey) : null;
      if (targetSt) {
        const dictKey = String(type);
        const used = Number(st.dailyClicks[dictKey]) || 0;
        const dailyMax = 10;
        const allowed = Math.min(reqCount, Math.max(0, dailyMax - used));
        if (allowed > 0) {
          st.dailyClicks[dictKey] = used + allowed;
          success = allowed;
          st.sentLikes[String(targetId)] = (Number(st.sentLikes[String(targetId)]) || 0) + allowed;
          withOtherState(targetId, function (ts) {
            const tst = socialState(ts);
            tst.likeCount = (Number(tst.likeCount) || 0) + allowed;
            if (!Array.isArray(tst.records)) tst.records = [];
            tst.records.unshift({
              roleId: selfId,
              name: s.player.name || "",
              ts: Date.now(),
              type: type,
              count: allowed
            });
            if (tst.records.length > 100) tst.records = tst.records.slice(0, 100);
          });
          store.save();
          if (ctx && typeof ctx.pushToRole === "function") {
            const pst = offlinePlayerInfo(targetId);
            if (pst && pst.state) {
              const tst = socialState(pst.state);
              ctx.pushToRole(targetId, [{
                name: "SCSocialClickLikeNtf",
                obj: { LikeCount: Number(tst.likeCount) || 0, DailyClickDict: {} }
              }]);
            }
          }
        }
      }
    }
    const dailyDict = {};
    Object.keys(st.dailyClicks || {}).forEach(function (k) { dailyDict[Number(k)] = Number(st.dailyClicks[k]) || 0; });
    return [{
      name: "SCSocialClickLikeInfoResp",
      obj: { DailyClickDict: dailyDict, SuccessClickCount: success, Type: type }
    }];
  },

  CSQueryRoleSocialLikeResourceDetailReq: function (ctx, body) {
    const s = store.get();
    const st = socialState(s);
    const targetId = Number(body && body.RoleId) || Number(s.player.roleId);
    const targetInfo = offlinePlayerInfo(targetId);
    const targetSt = targetInfo && targetInfo.state ? targetInfo.state : s;
    const tst = socialState(targetSt);
    const selfId = Number(s.player.roleId);
    const selfLike = targetId === selfId
      ? (Object.keys(st.sentLikes || {}).reduce(function (a, k) { return a + (Number(st.sentLikes[k]) || 0); }, 0))
      : (Number(st.sentLikes && st.sentLikes[String(targetId)]) || 0);
    return [{
      name: "SCQueryRoleSocialLikeResourceDetailResp",
      obj: { TotalCount: Number(tst.likeCount) || 0, SelfLikeCount: selfLike }
    }];
  },

  CSQuerySocialClickLikeActivityInfoReq: function (ctx, body) {
    const s = store.get();
    const actId = Number(body && body.ActId) || 0;
    const nowSec = Math.floor(Date.now() / 1000);
    return [{
      name: "SCQuerySocialClickLikeActivityInfoResp",
      obj: {
        StartTimeSec: nowSec - 86400,
        EndTimeSec: nowSec + 7 * 86400,
        RoleSimple: roleSimpleStruct(s, true),
        ActId: actId
      }
    }];
  },

  CSQuerySocialClickLikeActivityRankReq: function (ctx, body) {
    const s = store.get();
    return [{
      name: "SCQuerySocialClickLikeActivityRankResp",
      obj: {
        SelfRole: roleSimpleStruct(s, true),
        RankList: [roleSimpleStruct(s, true)]
      }
    }];
  },

  CSQuerySocialClickLikeRecordsReq: function (ctx, body) {
    const s = store.get();
    const st = socialState(s);
    const pageNum = Math.max(1, Number(body && body.PageNum) || 1);
    const pageSize = Math.max(1, Math.min(50, Number(body && body.PageSize) || 20));
    const all = Array.isArray(st.records) ? st.records : [];
    const start = (pageNum - 1) * pageSize;
    const slice = all.slice(start, start + pageSize).map(function (r) {
      const info = offlinePlayerInfo(r.roleId);
      const simple = info && info.state
        ? roleSimpleStruct(info.state, false)
        : couplePlaceholderSimple(r.roleId, r.name, 0);
      return {
        RoleSimple: simple,
        CreateTimeSec: Math.floor((Number(r.ts) || 0) / 1000),
        Type: Number(r.type) || 0,
        Count: Number(r.count) || 1,
        AwardType: 0
      };
    });
    return [{
      name: "SCQuerySocialClickLikeRecordsResp",
      obj: { Records: slice, PageNum: pageNum, PageSize: pageSize, TotalRecordCount: all.length }
    }];
  },

  // ---- 社交点赞查询 ----
  CSQueryNewSocialClickLikeReq: function (ctx, body) {
    const s = store.get();
    const st = socialState(s);
    const out = [{
      name: "SCQueryNewSocialClickLikeResp",
      obj: {
        LastSyncLikeCount: Number(st.lastSync) || 0,
        NewLikeCount: Math.max(0, (Number(st.likeCount) || 0) - (Number(st.lastSync) || 0)),
        RoleSimples: []
      }
    }];
    st.lastSync = Number(st.likeCount) || 0;
    store.save();
    return out;
  },

  // ---- 仙门中立建筑（世界地图上可占领的建筑）----
  // 单机世界的 SLG 地图只有资源点/怪物点，没有可占领建筑实体，所以真实结果就是空集合；
  // 若存档里真的出现了建筑实体（slg.buildings），按实体如实上报 MetaId / 占领仙门。
  CSQueryNeutralBuildingReq: function (ctx, body) {
    const s = store.get();
    const list = [];
    const buildings = (s.slg && Array.isArray(s.slg.buildings)) ? s.slg.buildings : [];
    buildings.forEach(function (b) {
      list.push({ MetaId: Number(b.metaId) || 0, GuildId: Number(b.guildId) || 0 });
    });
    return [{ name: "SCQueryNeutralBuildingResp", obj: { NeutralBuildings: list } }];
  },

  // ---- 仙舟押送（daily task 23007 的数据源）----
  CSSetOutFairyBoatReq: function (ctx, body) {
    const s = store.get();
    const boatIdx = Number(body && body.BoatIdx) || 1;
    const day = todayKey(Date.now());
    if (!s.fairyBoat || s.fairyBoat.day !== day) s.fairyBoat = { day: day, setOutCount: 0 };
    let sent = false;
    if ((Number(s.fairyBoat.setOutCount) || 0) < 5) {
      s.fairyBoat.setOutCount = (Number(s.fairyBoat.setOutCount) || 0) + 1;
      bumpCounter(s, "xianzhou", 1);
      sent = true;
    }
    const changed = evaluateTasks(s);
    store.save();
    const now = Date.now();
    const out = [{
      name: "SCSetOutFairyBoatResp",
      obj: {
        Boat: {
          BoatIdx: boatIdx,
          OwnerRoleId: Number(s.player.roleId),
          Vwid: Number(s.slg && s.slg.worldId) || 1,
          ArmyId: Number(body && body.ArmyId) || 0,
          StartTimeMs: now,
          EndTimeMs: now + 3600 * 1000,
          TotalTimeMs: 3600 * 1000
        }
      }
    }];
    const push = taskChangedPush(s, changed);
    if (push) out.push(push);
    if (!sent) out.push(itemListPush(s));
    return out;
  },

  CSSetOutFairyBoatPreviewReq: function (ctx, body) {
    const s = store.get();
    return [{
      name: "SCSetOutFairyBoatPreviewResp",
      obj: { CombatScore: playerCombatScore(s), BuildId: Number(body && body.BuildId) || DEFAULT_FORMATION }
    }];
  },

  CSQueryPersonalFairyBoatInfoReq: function (ctx, body) {
    const s = store.get();
    return [{
      name: "SCQueryPersonalFairyBoatInfoResp",
      obj: {
        Boats: [],
        SetOutCount: Number(s.fairyBoat && s.fairyBoat.setOutCount) || 0,
        GuildBoat: null,
        GetInShareBoatCount: 0,
        SetOutShareBoatCount: 0,
        SetOutCoupleBoatCount: 0
      }
    }];
  },

  CSRefreshFairyBoatReq: function (ctx, body) {
    const s = store.get();
    return [{
      name: "SCRefreshFairyBoatReq",
      obj: {
        Boat: {
          BoatIdx: Number(body && body.BoatIdx) || 1,
          OwnerRoleId: Number(s.player.roleId),
          Vwid: Number(s.slg && s.slg.worldId) || 1
        }
      }
    }];
  },

  // ---- 登天塔 · 仙盟同门章节（climbing_tbclimbingcharpter） ----
  CSQueryGuildClimbingDetailsReq: function (ctx, body) {
    const s = store.get();
    return [{ name: "SCQueryGuildClimbingDetailsResp", obj: guildClimbDetailsObj(s) }];
  },

  CSGetGuildClimbingChapterRewardReq: function (ctx, body) {
    const s = store.get();
    const chapterId = Number(body && body.ChapterId) || 0;
    const c = guildClimbState(s);
    const row = config.climbingChapter(chapterId);
    const passed = c ? (Number(c.passed[chapterId]) || 0) : 0;
    const out = [];
    if (c && row && Number(row.allies_num) > 0 && passed >= Number(row.allies_num) && c.claimed.indexOf(chapterId) < 0) {
      const items = config.pairsToItems(row.allies_reward);
      items.forEach(function (it) { addItem(s, it.ItemId, it.ItemNum); });
      c.claimed.push(chapterId);
      store.save();
      out.push({ name: "SCGetGuildClimbingChapterRewardResp", obj: Object.assign(guildClimbDetailsObj(s), { Items: items }) });
      out.push(itemListPush(s));
    } else {
      out.push({ name: "SCGetGuildClimbingChapterRewardResp", obj: Object.assign(guildClimbDetailsObj(s), { Items: [] }) });
    }
    return out;
  },

  // ---- 高优先 [N] 无响应映射协议补齐（真实逻辑 + 合法 SC 回包 + 落盘） ----
  CSGetCounterInfoReq: function (ctx, body) {
    const s = store.get();
    const selfId = Number(s.player.roleId) || 0;
    const targetId = Number(body && body.RoleId) || selfId;
    let st = s;
    if (targetId && targetId !== selfId) {
      const entry = realRoleById(targetId);
      if (entry && entry.state) st = entry.state;
    }
    const now = Date.now();
    if (st === s) store.save();
    return [{ name: "SCCounterInfo", obj: vip.counterInfoObj(st, now) }];
  },

  CSClearRedDot: function (ctx, body) {
    const s = store.get();
    const now = Date.now();
    if (!s.redDots || typeof s.redDots !== "object") s.redDots = {};
    const list = Array.isArray(body && body.RedDots) ? body.RedDots : [];
    const out = [];
    list.forEach(function (rd) {
      if (!rd || typeof rd !== "object") return;
      const type = Number(rd.RedDotType) || 0;
      if (type <= 0) return;
      s.redDots[String(type)] = { cnt: 0, clearedAt: now, prevCnt: Number(rd.Cnt) || 0 };
      out.push({ RedDotType: type, Cnt: 0 });
    });
    s.redDotUpdatedAt = now;
    store.save();
    return [{ name: "SCRedDotNofity", obj: { RedDots: out } }];
  },

  CSQueryMarqueeInfoReq: function (ctx, body) {
    const s = store.get();
    const ws = world.data();
    const nowSec = Math.floor(Date.now() / 1000);
    const raw = [];
    function collect(v) {
      if (Array.isArray(v)) v.forEach(function (x) { raw.push(x); });
      else if (v && typeof v === "object") {
        Object.keys(v).forEach(function (k) {
          const item = v[k];
          if (Array.isArray(item)) item.forEach(function (x) { raw.push(x); });
          else if (item && typeof item === "object") raw.push(item);
        });
      }
    }
    collect(s.marquees);
    collect(ws.marquees);
    const infos = [];
    raw.forEach(function (m) {
      if (!m || typeof m !== "object") return;
      const endSec = Number(m.EndTimeSec) || 0;
      const startSec = Number(m.StartTimeSec) || 0;
      if (endSec > 0 && endSec < nowSec) return;
      if (startSec > 0 && startSec > nowSec) return;
      infos.push({
        Id: Number(m.Id) || 0,
        CfgId: Number(m.CfgId) || 0,
        Param: Array.isArray(m.Param) ? m.Param.map(String) : [],
        StartTimeSec: startSec,
        EndTimeSec: endSec,
        ChannelType: Number(m.ChannelType) || 0,
        Limit: Number(m.Limit) || 0,
        Interval: Number(m.Interval) || 0,
        FromId: Number(m.FromId) || 0
      });
    });
    s.marqueeQueriedAt = Date.now();
    store.save();
    return [{ name: "SCNotifyMarqueeMsg", obj: { Infos: infos } }];
  },

  CSCityInfo: function (ctx, body) {
    const s = store.get();
    const selfId = Number(s.player.roleId) || 0;
    const id = Number(body && body.Id) || 0;
    const targetId = id > 0 ? id : selfId;
    const entry = targetId === selfId ? { state: s, roleId: selfId } : realRoleById(targetId);
    const st = entry && entry.state ? entry.state : s;
    if (st === s) {
      slgCityHpState(s);
      store.save();
    } else if (targetId > 0) {
      applyToOtherPlayer(targetId, function (ts) { slgCityHpState(ts); });
    }
    const payload = gvgRoleCityInfoObj(st, targetId);
    return [
      { name: "SCQueryGvgRoleCityInfoResp", obj: payload },
      {
        name: "SCSlgRoleCityInfoNtf",
        obj: {
          HPLeft: payload.RoleCityInfo.RoleCityHPLeft,
          LastRecoverTsMillis: payload.RoleCityInfo.LastRecoverHpTsMillis,
          BurnStateEndTsMillis: payload.RoleCityInfo.BurningEndTime
        }
      }
    ];
  },

  CSArmyFormSet: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const raw = body && body.MapArmyFormInfo && typeof body.MapArmyFormInfo === "object" ? body.MapArmyFormInfo : {};
    const id = Number(raw.Id) || 0;
    if (!slg.armyForms || typeof slg.armyForms !== "object") slg.armyForms = {};
    const form = {
      Id: id,
      HeroIds: Array.isArray(raw.HeroIds) ? raw.HeroIds.map(Number) : [],
      Soldiers: raw.Soldiers && typeof raw.Soldiers === "object" ? raw.Soldiers : {}
    };
    if (id > 0) slg.armyForms[String(id)] = form;
    slg.armyFormUpdatedAt = Date.now();
    store.save();
    return [{
      name: "SCSArmyFormSet",
      obj: { Id: id, SCError: { ErrCode: id > 0 ? 0 : 1, ErrMessage: id > 0 ? "" : "invalid form id", DebugMessage: "" } }
    }];
  },

  CSShieldChangeQuery: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    if (!Array.isArray(slg.shieldChangeLogs)) {
      const wsLogs = world.data().gvg && Array.isArray(world.data().gvg.shieldChangeLogs) ? world.data().gvg.shieldChangeLogs : [];
      slg.shieldChangeLogs = wsLogs.map(function (x) { return Object.assign({}, x); });
    }
    slg.shieldChangeQueryAt = Date.now();
    store.save();
    return [{ name: "SCShieldChangeSum", obj: { ShieldChangeLogs: slg.shieldChangeLogs } }];
  },

  CSShieldChangeDel: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    slg.shieldChangeLogs = [];
    slg.shieldChangeDelAt = Date.now();
    store.save();
    return [{ name: "SCShieldChangeSum", obj: { ShieldChangeLogs: [] } }];
  },

  CSChangeViewVwid: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const viewVwid = Number(body && body.ViewVwid) || 0;
    slg.viewVwid = viewVwid > 0 ? viewVwid : 0;
    slg.viewVwidUpdatedAt = Date.now();
    store.save();
    return [{ name: "SCNtfWorldInfo", obj: worldInfoNtf(s).obj }];
  },

  CSRoleChangeWorld: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const oldVwid = Number(slg.worldId) || 1;
    const vwid = Number(body && body.Vwid) || oldVwid;
    const cx = Number(body && body.CityX) || 0;
    const cy = Number(body && body.CityY) || 0;
    const size = config.slgMapSize(2);
    if (vwid !== oldVwid) {
      slg.worldId = vwid;
      slg.nodes = [];
      slg.nodesCenterX = cx > 0 ? Math.min(size.width - 1, cx) : Number(slg.x) || 15;
      slg.nodesCenterY = cy > 0 ? Math.min(size.height - 1, cy) : Number(slg.y) || 15;
    }
    if (cx >= 1 && cx < size.width) { slg.x = cx; slg.homeX = cx; }
    if (cy >= 1 && cy < size.height) { slg.y = cy; slg.homeY = cy; }
    slg.viewVwid = 0;
    slg.worldChangedAt = Date.now();
    ensureSlg(s);
    store.save();
    return [
      { name: "SCRoleChangeWorldSuccess", obj: { FromVwid: oldVwid, NowWorldInfo: worldInfoObj(s), IsForceKick: false } },
      worldInfoNtf(s)
    ];
  },

  CSSLGArrmyAttack: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const formation = Number(body && body.BattleFormationType) || DEFAULT_FORMATION;
    slg.armyAttackFormation = formation;
    slg.armyAttackAt = Date.now();
    store.save();
    return [{ name: "SCSLGQueryCanAttackArmy", obj: { BattleFormationType: formation } }];
  },

  CSMarkRadarTaskHelpRead: function (ctx, body) {
    const s = store.get();
    const r = ensureRadar(s, Date.now());
    const ids = Array.isArray(body && body.TaskPersistIds) ? body.TaskPersistIds.map(Number) : [];
    r.tasks.forEach(function (t) {
      if (!ids.length || ids.indexOf(Number(t.persistId)) >= 0) t.helpRead = true;
    });
    r.helpReadAt = Date.now();
    store.save();
    return [{ name: "SCQueryRadarInfo", obj: { RadarData: radarDataObj(s) } }];
  },

  CSGuildShieldTaskQueryReq: function (ctx, body) {
    const s = store.get();
    const beans = guildShieldTaskBeans(s);
    persistGuildRegistry();
    store.save();
    return [{ name: "SCGuildShieldTaskInfo", obj: { GuildShieldTaskBeans: beans } }];
  },

  CSGuildShieldTaskReward: function (ctx, body) {
    const s = store.get();
    const ids = Array.isArray(body && body.TaskIds) ? body.TaskIds.map(Number) : [];
    const info = ensureGuildShieldState(s);
    const rewards = [];
    if (info && ids.length) {
      ids.forEach(function (tid) {
        const bean = guildShieldTaskStatus(s, tid);
        if (Number(bean.TaskStatus) !== 1) return;
        if (info.sh.taskRewarded.indexOf(tid) < 0) info.sh.taskRewarded.push(tid);
        const row = config.taskRow(tid);
        config.pairsToItems((row && row.reward) || []).forEach(function (it) {
          addItem(s, it.ItemId, it.ItemNum);
          rewards.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
        });
      });
      const curTasks = Array.isArray(info.row.lvup_task)
        ? info.row.lvup_task.map(Number).filter(function (x) { return x > 0; })
        : [];
      if (curTasks.length && curTasks.every(function (id) { return info.sh.taskRewarded.indexOf(id) >= 0; })) {
        const next = info.rows.find(function (r) { return Number(r.lv) === Number(info.sh.lv) + 1; });
        if (next) {
          info.sh.lv = Number(next.lv) || info.sh.lv + 1;
          info.sh.hp = Number(next.shield_hp) || info.sh.hp;
          info.g.shieldLv = info.sh.lv;
          info.g.shieldHp = info.sh.hp;
        }
      }
      info.sh.lastUpdateMs = Date.now();
      persistGuildRegistry();
      store.save();
    }
    const out = [{ name: "SCGuildShieldTaskInfo", obj: { GuildShieldTaskBeans: guildShieldTaskBeans(s) } }];
    if (rewards.length) out.push(itemListPush(s));
    return out;
  },

  CSQueryGuildBFMainInfoReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    const slg = ensureSlg(s);
    const vwid = Number(slg.worldId) || 1;
    const now = Date.now();
    if (!s.guildBF || typeof s.guildBF !== "object") s.guildBF = { battleUniqueId: 0 };
    const teamInfos = {};
    if (g) {
      const members = guildMembers(g, s);
      const score = Number(g.bfScore) || Number(g.totalStars) || playerCombatScore(s);
      teamInfos["1"] = {
        GuildId: Number(g.id) || 0,
        TeamId: 1,
        TotalScore: score,
        GuildName: g.name || "",
        InBattleRoleCount: members.length,
        ScorePerSec: 0,
        GuildInfo: {
          GuildId: Number(g.id) || 0,
          GuildName: g.name || "",
          GuildFlagId: Number(g.flagId) || 1,
          GuildFlagColor: Number(g.flagColor) || 0,
          GuildRegionColor: 0,
          ServerId: s.player.serverId,
          OrgServerId: s.player.serverId,
          GuildSimpleName: g.simpleName || String(g.name || "").slice(0, 2),
          GuildLevel: Number(g.level) || 1,
          GuildSect: Number(g.sect) || 0,
          GuildBannerColor: Number(g.bannerColor) || 0,
          CombatScore: score,
          Score: score,
          Rank: 1
        }
      };
    }
    s.guildBF.queriedAt = now;
    s.guildBF.vwid = vwid;
    store.save();
    return [{
      name: "SCGuildBFMainInfoNtf",
      obj: {
        HeadSummary: {
          Vwid: vwid,
          BattleUniqueId: Number(s.guildBF.battleUniqueId) || 0,
          BattleStage: Number(s.guildBF.battleStage) || 0,
          BattleStartTimeMs: Number(s.guildBF.battleStartTimeMs) || 0,
          TeamInfos: teamInfos,
          CoffinInfos: {},
          AirDropRefreshTimeMs: [],
          BackWaterTeamId: 0,
          BackWaterBuffInfo: {}
        }
      }
    }];
  },

  CSGetGuildRepairRankListReq: function (ctx, body) {
    const s = store.get();
    const list = [];
    const known = new Set();
    allGuilds().forEach(function (g) {
      const obj = guildBasicObjForGuild(s, g);
      if (obj && obj.GuildID > 0) {
        list.push(obj);
        known.add(Number(obj.GuildID));
      }
    });
    realGuildEntries().forEach(function (rg) {
      if (known.has(Number(rg.guildId))) return;
      known.add(Number(rg.guildId));
      list.push({
        GuildID: Number(rg.guildId) || 0,
        ServerID: Number(rg.serverId) || 1,
        GuildName: rg.name || "",
        GuildFlag: Number(rg.flagId) || 1,
        CombatScore: Number(rg.combat) || 0,
        InnerNotice: "",
        OuterNotice: "",
        IsDisbanded: false,
        NeedApprove: false,
        CreateTimestamp: 0,
        HistoryBattleScore: 0,
        MemberCount: Number(rg.members) || 0,
        PresidentRoleId: 0,
        PresidentName: "",
        Exp: 0,
        SevenDayActiveValue: 0,
        Level: Number(rg.level) || 1,
        OrgServerId: Number(rg.serverId) || 1,
        JoinBattleScoreRequirement: 0,
        RefuseApplyWhenFull: false,
        WeChatInfo: "",
        GuildFlagColor: Number(rg.flagColor) || 0,
        RepairExp: 0,
        RepairTime: 0,
        SpiritPoolExp: 0,
        JoinRoleJulingzhenRequirement: 0,
        GuildSimpleName: rg.simpleName || "",
        GuildSect: 1,
        GuildBannerColor: 0
      });
    });
    list.sort(function (a, b) {
      return (Number(b.RepairExp) || 0) - (Number(a.RepairExp) || 0) ||
        (Number(b.CombatScore) || 0) - (Number(a.CombatScore) || 0) ||
        (Number(a.GuildID) || 0) - (Number(b.GuildID) || 0);
    });
    s.guildRepairRankQueriedAt = Date.now();
    store.save();
    return [{ name: "SCGetGuildRepaireRankListResp", obj: { Infos: list.slice(0, 100) } }];
  },

  CSQuickReplacePresidentReq: function (ctx, body) {
    const s = store.get();
    const g = s.guild ? guildState(s) : null;
    const selfId = Number(s.player.roleId) || 0;
    if (!g) return [{ name: "SCGuildTransferPresidentResp", obj: { Result: 1, TargetPlayerId: 0 } }];
    const members = guildMembers(g, s);
    const me = members.find(function (m) { return Number(m.roleId) === selfId; });
    if (!me || Number(me.position) !== 1) {
      return [{ name: "SCGuildTransferPresidentResp", obj: { Result: 1, TargetPlayerId: Number(g.presidentRoleId) || 0 } }];
    }
    const candidates = members.filter(function (m) { return Number(m.roleId) !== selfId; })
      .sort(function (a, b) {
        return (Number(a.position) || 99) - (Number(b.position) || 99) ||
          (Number(b.battleScore) || 0) - (Number(a.battleScore) || 0);
      });
    const target = candidates[0] || null;
    if (!target) {
      return [{ name: "SCGuildTransferPresidentResp", obj: { Result: 2, TargetPlayerId: selfId } }];
    }
    const oldPresidentId = Number(g.presidentRoleId) || selfId;
    members.forEach(function (m) {
      if (Number(m.roleId) === Number(target.roleId)) m.position = 1;
      else if (Number(m.roleId) === selfId || Number(m.roleId) === oldPresidentId) m.position = 5;
    });
    g.lastPresidentRoleId = oldPresidentId;
    g.presidentRoleId = Number(target.roleId);
    g.quickReplaceAt = Date.now();
    guildLogPush(g, s, 9, s.player.name || String(selfId), target.name || String(target.roleId));
    persistGuildRegistry();
    store.save();
    return [
      { name: "SCGuildTransferPresidentResp", obj: { Result: 0, TargetPlayerId: Number(target.roleId) || 0 } },
      {
        name: "SCGuildMainInfoResp",
        obj: {
          Result: 0,
          GuildInfo: guildBasicObj(s),
          MemberInfos: members.map(function (m) { return guildMemberInfoObj(s, m); }),
          LogInfos: [],
          LogInfosV2: guildLogListObj(g),
          StarData: guildStarObj(s),
          GuildHallBasicInfo: guildHallObj(s),
          PositionCustomNames: [],
          RegionBuildingNum: 0,
          RemainDeclareCount: 0,
          RemainDeclareRecoverSec: 0,
          ComeOnCoolDownMs: 0,
          ComeOnFreeMap: {},
          TransferPresidentCountdownSec: 0
        }
      }
    ];
  },

  CSQuickChangeGuildCoolDownOptReq: function (ctx, body) {
    const s = store.get();
    const opt = Number(body && body.Opt) || 0;
    const targetGuildId = Number(body && body.TargetGuildId) || 0;
    const now = Date.now();
    if (!s.guildCoolDownOpts || typeof s.guildCoolDownOpts !== "object") s.guildCoolDownOpts = {};
    s.guildCoolDownOpts[String(targetGuildId)] = { opt: opt, ts: now, day: todayKey(now) };
    if (s.guildApply && Number(s.guildApply.guildId) === targetGuildId) {
      s.guildApply.coolDownOpt = opt;
      s.guildApply.coolDownOptAt = now;
      if (opt === 2) s.guildApply.coolDownConfirmed = true;
      if (opt === 1) s.guildApply.coolDownCanceled = true;
    }
    store.save();
    const g = targetGuildId > 0 ? guildById(targetGuildId) : null;
    const applies = g && Array.isArray(g.applies) ? g.applies : [];
    return [
      { name: "SCGuildCancelApplyResp", obj: { Result: 0, GuildId: targetGuildId } },
      { name: "SCGuildApplyChangeNtf", obj: { IsListEmpty: applies.length === 0 } }
    ];
  },

  CSQueryGvGDuelDailyRankListReq: function (ctx, body) {
    const s = store.get();
    const dayNumber = Number(body && body.DayNumber) || 1;
    const entries = realRoleEntries().slice();
    const selfId = Number(s.player.roleId) || 0;
    if (!entries.some(function (e) { return Number(e.roleId) === selfId; })) {
      entries.push({ roleId: selfId, state: s, name: s.player.name || "" });
    }
    const rows = entries.map(function (e) {
      const st = e.state || s;
      const score = playerCombatScore(st);
      const gid = st.guild ? Number(st.guild.id) || 0 : 0;
      return {
        RoleSimple: roleSimpleStruct(st, false),
        CurRank: 0,
        CurScore: score,
        GuildId: gid,
        _roleId: Number(e.roleId) || Number(st.player.roleId) || 0
      };
    });
    rows.sort(function (a, b) {
      return (Number(b.CurScore) || 0) - (Number(a.CurScore) || 0) ||
        (Number(a._roleId) || 0) - (Number(b._roleId) || 0);
    });
    rows.forEach(function (r, i) { r.CurRank = i + 1; });
    const selfRow = rows.find(function (r) { return Number(r._roleId) === selfId; }) || rows[0];
    rows.forEach(function (r) { delete r._roleId; });
    if (selfRow) delete selfRow._roleId;
    if (!s.gvGDuelDailyRank || typeof s.gvGDuelDailyRank !== "object") s.gvGDuelDailyRank = {};
    s.gvGDuelDailyRank[String(dayNumber)] = {
      queriedAt: Date.now(),
      selfRank: selfRow ? selfRow.CurRank : 0,
      count: rows.length
    };
    store.save();
    return [{
      name: "SCQueryGvGDuelDailyRankListRespV2",
      obj: { RankList: rows, SelfRank: selfRow || null }
    }];
  },

  CSGoToTimeLimitedTaskTargetReq: function (ctx, body) {
    const s = store.get();
    const slg = ensureSlg(s);
    const taskId = Number(body && body.TaskId) || 0;
    const rows = config.rawTable("task_tbtaskchapterlimited") || [];
    const row = rows.find(function (r) { return Number(r && r.id) === taskId; }) || null;
    let x = Number(slg.x) || 15;
    let y = Number(slg.y) || 15;
    let monRow = null;
    if (row && Number(row.id_boss) > 0) {
      const mons = config.rawTable("slg_res_tbslgmonster") || [];
      monRow = mons.find(function (r) { return Number(r && r.id) === Number(row.id_boss); }) || null;
    }
    if (!slg.limitedNodes || typeof slg.limitedNodes !== "object") slg.limitedNodes = {};
    const existing = taskId > 0 ? slg.limitedNodes[String(taskId)] : null;
    if (existing && Number(existing.x) > 0 && Number(existing.y) > 0) {
      x = Number(existing.x);
      y = Number(existing.y);
    } else if (taskId > 0) {
      const size = config.slgMapSize(2);
      const seed = taskId * 37;
      const mapCx = Math.floor(size.width / 2);
      const mapCy = Math.floor(size.height / 2);
      const fallbackX = Math.max(1, Math.min(size.width - 1, (monRow && Number(monRow.x) > 0) ? Number(monRow.x) : (mapCx + (seed % 21) - 10)));
      const fallbackY = Math.max(1, Math.min(size.height - 1, (monRow && Number(monRow.y) > 0) ? Number(monRow.y) : (mapCy + (Math.floor(seed / 21) % 21) - 10)));
      const nodeMatch = (slg.nodes || []).find(function (n) { return monRow && Number(n.metaId) === Number(monRow.id); }) ||
        (slg.nodes || []).find(function (n) { return Number(n.type) === 2 && monRow && Number(n.level) === Number(monRow.level); });
      if (nodeMatch) {
        x = Number(nodeMatch.x) || fallbackX;
        y = Number(nodeMatch.y) || fallbackY;
      } else {
        x = fallbackX;
        y = fallbackY;
      }
      slg.limitedNodes[String(taskId)] = {
        taskId: taskId,
        metaId: monRow ? Number(monRow.id) || 0 : 0,
        monsterId: monRow ? Number(monRow.monster_id) || 0 : 0,
        level: monRow ? Number(monRow.level) || 1 : 1,
        x: x,
        y: y,
        vwid: Number(slg.worldId) || 1,
        updatedAt: Date.now()
      };
    }
    slg.lastTimeLimitedTarget = { taskId: taskId, x: x, y: y, vwid: Number(slg.worldId) || 1, ts: Date.now() };
    store.save();
    return [{
      name: "SCGoToTimeLimitedTaskResp",
      obj: { Pos: { X: x, Y: y, Vwid: Number(slg.worldId) || 1 } }
    }];
  },

  CSTraningGroundGetOfflineRewardReq: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    const now = Date.now();
    if (!s.trainingGround || typeof s.trainingGround !== "object") s.trainingGround = { lastOfflineAt: 0 };
    const started = Number(s.trainingGround.lastOfflineAt) || Number(p.lastOffline) || now;
    const limitMs = 12 * 3600 * 1000;
    const offlineMs = Math.max(0, Math.min(limitMs, now - started));
    const stageId = (s.battle && s.battle.stage) || 1001;
    const row = config.barrierRow(stageId);
    const rate = Math.max(60000, Number(row && row.offline_rate) || 60000);
    const cycles = Math.floor(offlineMs / rate);
    const baseItems = config.pairsToItems(row && row.offline_rewards);
    const items = baseItems.map(function (it) {
      return { ItemId: it.ItemId, ItemNum: Math.max(0, Math.floor(it.ItemNum * cycles)) };
    }).filter(function (it) { return it.ItemNum > 0; });
    s.trainingGround.lastOfflineAt = now;
    s.trainingGround.lastPreview = { offlineMs: offlineMs, cycles: cycles, items: items, at: now };
    store.save();
    return [{
      name: "SCTrainingGroundPreviewOfflineRewardResp",
      obj: { OfflineTime: Math.floor(offlineMs / 1000), Items: items }
    }];
  },

  CSBattleHookStartReq: function (ctx, body) {
    const s = store.get();
    const p = s.player;
    const stageId = Number(body && body.BattleStageId) || (s.battle && s.battle.stage) || 1001;
    const query = !!(body && body.Query);
    const b = pveStageBattleBundle(s, stageId);
    const reportId = "hook-" + stageId + "-" + p.roleId + "-" + Date.now();
    const seed = Math.floor(Math.random() * 0x7fffffff) + 1;
    s.battle = s.battle || { open: true, stage: stageId, pass: 0 };
    s.battle.open = true;
    s.battle.hook = {
      roleId: Number(body && body.RoleId) || Number(p.roleId) || 0,
      stageId: stageId,
      query: query,
      startedAt: Date.now()
    };
    s.battle.pending = { stageId: stageId, battleType: 1, reqIndex: 0, reportId: reportId, seed: seed, createdAt: Date.now(), hook: true };
    store.save();
    return [
      {
        name: "SCBattleStartResp",
        obj: {
          RoleId: Number(body && body.RoleId) || Number(p.roleId) || 0,
          BattleType: 1,
          BattleId: stageId,
          ReqIndex: 0,
          Query: query,
          BattleV2: {
            Attacker: b.attacker,
            Defender: b.defender,
            RandomSeed: seed,
            ReportUniqueId: reportId,
            MonsterGroupId: b.monsterGroupId,
            SceneId: b.sceneId,
            BattleRound: 0,
            SkillPause: false,
            SceneBuffers: []
          }
        }
      },
      {
        name: "SCBattleStageInfoResp",
        obj: { RoleId: p.roleId, IsOpen: true, OfflineLimit: OFFLINE_LIMIT_MS, BattleStageInfo: battleStageObj(s) }
      }
    ];
  },

  CSGetRpgNormalBattleStructReq: function (ctx, body) {
    const s = store.get();
    const selfId = Number(s.player.roleId) || 0;
    const roleId = Number(body && body.RoleId) || selfId;
    const entry = roleId === selfId ? { state: s } : realRoleById(roleId);
    const st = entry && entry.state ? entry.state : s;
    const stageId = (st.battle && st.battle.stage) || 1001;
    const battleTypeId = Number(body && body.BattleTypeId) || 1;
    const withSoliders = !!(body && body.WithSoliders);
    const bundle = pveStageBattleBundle(st, stageId);
    if (st === s) {
      s.battle = s.battle || { open: true, stage: stageId, pass: 0 };
      s.battle.normalStructReq = { roleId: roleId, battleTypeId: battleTypeId, withSoliders: withSoliders, ts: Date.now() };
      store.save();
    }
    return [{
      name: "SCUpdateBattleObjectResp",
      obj: { Attacker: bundle.attacker, battleTypeId: battleTypeId, withSoliders: withSoliders }
    }];
  },

  CSChatForbbidReportReq: function (ctx, body) {
    const s = store.get();
    const targetId = Number(body && body.TargetRoleId) || 0;
    const selfId = Number(s.player.roleId) || 0;
    if (!Array.isArray(s.chatForbbidReports)) s.chatForbbidReports = [];
    const now = Date.now();
    const valid = targetId > 0 && targetId !== selfId;
    if (valid && !s.chatForbbidReports.some(function (r) {
      return Number(r.targetRoleId) === targetId && now - (Number(r.ts) || 0) < 60000;
    })) {
      s.chatForbbidReports.push({ targetRoleId: targetId, ts: now });
      if (s.chatForbbidReports.length > 100) s.chatForbbidReports = s.chatForbbidReports.slice(-100);
      bumpCounter(s, "chatForbbidReports", 1);
    }
    s.chatForbbidReportAt = now;
    store.save();
    return [{ name: "SCError", obj: { ErrCode: valid ? 0 : 1, ErrMessage: valid ? "" : "invalid target", DebugMessage: "" } }];
  }
};

const explicitResponseNames = {
  CSServerListLS: "SCServerListResp",
  CSGetServerList: "SCGetServerList",
  CSLogin: "SCLoginResp",
  CSReLogin: "SCReLoginResp",
  CSPing: "SCPong",
  CSLogoff: "SCLogoff",
  CSRoleInfoCR: "SCRoleInfoResp",
  CSQueryRadarInfo: "SCQueryRadarInfo",
  CSQuerySlgRoleInfo: "SCQuerySlgRoleInfo",
  CSBattleStageInfoReq: "SCBattleStageInfoResp",
  CSQueryAssistDetailReq: "SCQueryAssistDetailResp",
  CSGetPetPatrolInfoReq: "SCPetPatrolResp",
  // 下面这些请求的名字和响应完全不对应（或响应是 Ntf 而不是 Resp），
  // 命名推导无法命中，客户端回调会永久挂死，必须显式登记。
  CSGuildHallInfoReq: "SCGuildHallInfoResp",
  CSGuildTechInfoQueryReq: "SCGuildTechInfosNtf",
  CSGuildTechRefreshDonateTimesReq: "SCGuildTechRefreshDonateTimesResp",
  CSGuildGetDaidyChestReq2: "SCGuildDaidyChestResp2",
  CSGuildSendWechatNtfReq2: "SCGuildSendWechatNtfResp2",
  CSChangeGuildSimpleNameReq2: "SCChangeGuildSimpleNameResp2",
  CSFetchSelfSeasonTeamInfoReq: "SCFetchSelfSeasonTeamInfoNtf",
  CSMail2DeleteReq: "SCMail2OperateResp",
  CSMail2ReadReq: "SCMail2OperateResp",
  CSTaskSubmitItemsReq: "SCTaskTaskSubmitItemsResp",
  // 主响应名与 CS 请求名无法按命名规则推导（或首帧为前置推送）的显式映射：
  CSSelectProfessionReq: "CSSelectProfessionResp",
  CSFairySleepwalkGroupReq: "SCFairySleepwalkGroupResp",
  CSFinalSeasonPreActServerVolUpdateReq: "SCFinalSeasonPreActServerVolResp",
  CSQueryGuildWeekBossAttackRecordsReq: "SCQueryGuildWeekBossAttackRecordResp",
  CSThankGuildFairyBoatGuardReq: "SCQueryGuildFairyBoatResp",
  CSAssignGuildFairyBoatGuardReq: "SCQueryGuildFairyBoatDetailResp",
  CSGuildFairyBoatEnqueueReq: "SCQueryGuildFairyBoatDetailResp",
  CSRefreshGuildFairyBoatReq: "SCQueryGuildFairyBoatDetailResp",
  CSRecieveGuildFairyBoatReq: "SCRecieveGuildFairyBoatItemResp",
  CSQueryGuildFairyBoatFromShareReq: "SCQueryGuildFairyBoatDetailResp",
  CSFightCheckReq: "SCFightResultRespV2",
  CSBattleStageStartReq: "SCBattleStartResp",
  CSTrainSolidersReq: "SCTrainSoliderResp",
  CSFairyLotteryV2GroupReq: "SCFairyLotteryV2GroupResp",
  CSApprenticeUpdateReq: "SCApprenticeUpdateResp",
  CSGetPetInfoReq: "SCPetResp",
  CSSeasonTeamFetchListReq2: "SCSeasonTeamFetchListResp2",
  CSSocialClickLikeReq: "SCSocialClickLikeInfoResp",
  CSS2SeasonResExchangeQueryInfoReq: "SCS2SeasonResExchangeInfoResp",
  CSS2SeasonResExchangeStartReq: "SCS2SeasonResExchangeInfoResp",
  CSEnterMapReqNew: "SCEnterMapResp",
  CSSlgJoinRallyInfoReq: "SCSlgJoinRallyInfoNtf",
  CSArmyReturn: "SCArmyReturnCityResp",
  CSQueryArmyProgressInfoReq: "SCNoticeArmyProgressInfoNtf",
  CSQueryGvgAttackedAlertInfosReq: "SCGvgAttackedAlertInfosNtf",
  CSFinishRadarTaskByEnergy: "SCAssignRadarTaskNode",
  CSMailNxQueryChannel: "SCMailNxResp",
  CSMailNxQueryMailReq: "SCMailNxResp",
  CSMailNxChangeStatus: "SCMailNxChangeRespV2",
  CSMailNxQueryFavorites: "SCMailNxFavoritesResp",
  CSGetRechargeCounter: "SCRechargeCounter",
  CSGuildMobilizeTaskOpReq: "SCGuildMobilizeTaskSlotNtf",
  CSGVGDouFa3V3DeleteRevengeReq: "SCGVGDouFa3V3GetRevengeListResp",
  // 仙门互助无独立回包的显式映射
  CSGuildHelpPublishReq: "SCGuildGetMutualAidListResp",
  CSGuildHelpOthersReq: "SCGuildHelpOtherReduceTimeResp",
  CSGuildHelpProgressRewardReq: "SCGuildHelpOtherReduceTimeResp",
  // 高优先 [N] 无响应映射协议：补齐与客户端可识别的 SC 回包映射
  CSGetCounterInfoReq: "SCCounterInfo",
  CSClearRedDot: "SCRedDotNofity",
  CSQueryMarqueeInfoReq: "SCNotifyMarqueeMsg",
  CSCityInfo: "SCQueryGvgRoleCityInfoResp",
  CSArmyFormSet: "SCSArmyFormSet",
  CSShieldChangeQuery: "SCShieldChangeSum",
  CSShieldChangeDel: "SCShieldChangeSum",
  CSChangeViewVwid: "SCNtfWorldInfo",
  CSRoleChangeWorld: "SCRoleChangeWorldSuccess",
  CSSLGArrmyAttack: "SCSLGQueryCanAttackArmy",
  CSMarkRadarTaskHelpRead: "SCQueryRadarInfo",
  CSGuildShieldTaskQueryReq: "SCGuildShieldTaskInfo",
  CSGuildShieldTaskReward: "SCGuildShieldTaskInfo",
  CSQueryGuildBFMainInfoReq: "SCGuildBFMainInfoNtf",
  CSGetGuildRepairRankListReq: "SCGetGuildRepaireRankListResp",
  CSQuickReplacePresidentReq: "SCGuildTransferPresidentResp",
  CSQuickChangeGuildCoolDownOptReq: "SCGuildCancelApplyResp",
  CSQueryGvGDuelDailyRankListReq: "SCQueryGvGDuelDailyRankListRespV2",
  CSGoToTimeLimitedTaskTargetReq: "SCGoToTimeLimitedTaskResp",
  CSTraningGroundGetOfflineRewardReq: "SCTrainingGroundPreviewOfflineRewardResp",
  CSBattleHookStartReq: "SCBattleStartResp",
  CSGetRpgNormalBattleStructReq: "SCUpdateBattleObjectResp",
  CSChatForbbidReportReq: "SCError",
  CSPrestigeSetPeakFairyReq: "SCPrestigeSetPeakFairyResp",
  CSUpgradeSolidersReqV3: "SCUpgradeSolidersRespV3",
  CSUpgradeSoliders: "SCUpgradeSoliders",
  CSCollectUpgradeSoliders: "SCCollectUpgradeSoliders",
  CSRefreshHospitalInfoReq: "SCRefreshHospitalInfoResp",
  CSHealSolidersReq: "SCHealSolidersResp",
  CSCollectHealSolidersReq: "SCCollectHealSolidersResp",
  CSSoldierHealSpeedUpReq: "SCSoldierHealSpeedUpResp",
  CSArmyRecall: "SCArmyRecallResp",
  CSArmyFormInfo: "SCArmyFormInfo"
};

// 核心养成 / 主线后段子系统（主角/弟子成长、天赋神通天书法宝、丹房、渡劫、
// 编队与战斗队列、装备与至宝、仙友养成、宠物与弟子社交）统一挂载到显式派发表。
const createGrowthHandlers = require("./growth_handlers");
const growth = createGrowthHandlers({
  store: store,
  config: config,
  proto: proto,
  addItem: addItem,
  consumeItems: consumeItems,
  itemListObj: itemListObj,
  itemListPush: itemListPush,
  roleInfo: roleInfo,
  rolePropsObj: rolePropsObj,
  playerCombatScore: playerCombatScore,
  roleCombatMap: roleCombatMap,
  buildingInfoObj: buildingInfoObj,
  buildingLevel: buildingLevel,
  evaluateTasks: evaluateTasks,
  taskChangedPush: taskChangedPush,
  ensureShentong: ensureShentong,
  shenTongInfoObj: shenTongInfoObj,
  apprenticeInfoObj: apprenticeInfoObj,
  apprenticeObj: apprenticeObj,
  repairApprentices: repairApprentices,
  buildDiscipleFromConfig: buildDiscipleFromConfig,
  discipleConfigById: discipleConfigById,
  recruitDeadlineForOutput: recruitDeadlineForOutput,
  recruitCandidateNameKey: recruitCandidateNameKey,
  recruitCandidateAttrSignature: recruitCandidateAttrSignature,
  normalizeRecruitSchedule: normalizeRecruitSchedule,
  fairyListObj: fairyListObj,
  fairyCfgById: fairyCfgById,
  gearObj: gearObj,
  gearListObj: gearListObj,
  gear3ListObj: gear3ListObj,
  gearCfgById: gearCfgById,
  gearAttrsFor: gearAttrsFor,
  artifactListObj: artifactListObj,
  petListObj: petListObj,
  itemConfigById: itemConfigById,
  firstNumeric: firstNumeric,
  bumpCounter: bumpCounter,
  pveStageBattleBundle: pveStageBattleBundle,
  buildFightDetailsV2: buildFightDetailsV2,
  battleStageObj: battleStageObj
});
Object.assign(explicit, growth.handlers);
Object.assign(explicitResponseNames, growth.responseNames);

// PVE / 探索 / 跨服战争子系统（登天塔、秘境迷宫、心魔、虚天、天南、精卫/流星/冥霄、
// 世界 Boss 扩展、荒原/跨服战场/区域战争、宗门灵气、自动挂机）统一挂载。
const createPveHandlers = require("./pve_handlers");
const pve = createPveHandlers({
  store: store,
  config: config,
  proto: proto,
  addItem: addItem,
  itemListPush: itemListPush,
  rolePropsObj: rolePropsObj,
  playerCombatScore: playerCombatScore,
  buildingLevel: buildingLevel,
  evaluateTasks: evaluateTasks,
  taskChangedPush: taskChangedPush,
  fairyListObj: fairyListObj
});
Object.assign(explicit, pve.handlers);
Object.assign(explicitResponseNames, pve.responseNames);

// 仙门深度玩法子系统（庆典 / 仙舟出海 / 帮派战斗活动 / 帮派管理）统一挂载。
const createGuildHandlers = require("./guild_handlers");
const guild = createGuildHandlers({
  store: store,
  config: config,
  proto: proto,
  addItem: addItem,
  itemListPush: itemListPush,
  playerCombatScore: playerCombatScore,
  roleSimpleStruct: roleSimpleStruct,
  guildState: guildState,
  guildMembers: guildMembers,
  guildById: guildById,
  allGuilds: allGuilds,
  loadGuildRegistry: loadGuildRegistry,
  persistGuildRegistry: persistGuildRegistry,
  guildNewActiveState: guildNewActiveState,
  applyToOtherPlayer: applyToOtherPlayer,
  offlinePlayerInfo: offlinePlayerInfo,
  guildBasicObj: guildBasicObj,
  selfGuildInfoObj: selfGuildInfoObj,
  guildApplyList: guildApplyList,
  guildApplyInfoObj: guildApplyInfoObj,
  guildLogPush: guildLogPush,
  world: world,
  evaluateTasks: evaluateTasks,
  taskChangedPush: taskChangedPush
});
Object.assign(explicit, guild.handlers);
Object.assign(explicitResponseNames, guild.responseNames);

// 跨服 / 竞技 / 赛季子系统（巅峰赛与竞猜、转服、S0/S2 资源与终赛季预演）统一挂载。
const createCrossHandlers = require("./cross_handlers");
const cross = createCrossHandlers({
  store: store,
  config: config,
  proto: proto,
  world: world,
  addItem: addItem,
  consumeItems: consumeItems,
  itemListPush: itemListPush,
  itemListObj: itemListObj,
  roleSimpleStruct: roleSimpleStruct,
  rolePropsObj: rolePropsObj,
  playerCombatScore: playerCombatScore,
  buildingLevel: buildingLevel,
  evaluateTasks: evaluateTasks,
  taskChangedPush: taskChangedPush,
  realRoleEntries: realRoleEntries,
  realRoleById: realRoleById,
  serverTotals: serverTotals,
  guildEntrySimple: guildEntrySimple,
  couplePlaceholderSimple: couplePlaceholderSimple,
  allGuilds: allGuilds,
  guildById: guildById,
  seasonState: seasonState,
  todayKey: todayKey
});
Object.assign(explicit, cross.handlers);
Object.assign(explicitResponseNames, cross.responseNames);

// 交易 / 社交扩展子系统（拍卖行 / 物品交换 / 红包 / 师徒 / 排行榜高光 /
// 分享礼包码 / 订阅问卷特权卡 / 邮件扩展）统一挂载。
const createSocialHandlers = require("./social_handlers");
const social = createSocialHandlers({
  store: store,
  config: config,
  proto: proto,
  world: world,
  addItem: addItem,
  consumeItems: consumeItems,
  itemListPush: itemListPush,
  itemListObj: itemListObj,
  playerCombatScore: playerCombatScore,
  buildingLevel: buildingLevel,
  roleSimpleStruct: roleSimpleStruct,
  applyToOtherPlayer: applyToOtherPlayer,
  withOtherState: withOtherState,
  offlinePlayerInfo: offlinePlayerInfo,
  realRoleEntries: realRoleEntries,
  realRoleById: realRoleById,
  guildBasicObj: guildBasicObj,
  allGuilds: allGuilds,
  mailListObj: mailListObj,
  mailNxObj: mailNxObj,
  mailNxResp: mailNxResp,
  mailNxNotifyObj: mailNxNotifyObj,
  roleInfo: roleInfo,
  rolePropsObj: rolePropsObj,
  rechargeState: rechargeState,
  rechargeCounterObj: rechargeCounterObj
});
Object.assign(explicit, social.handlers);
Object.assign(explicitResponseNames, social.responseNames);

// 限时运营小游戏（元宝树 / 赐福 / 开箱 / 炸弹 / 大富翁 / 宾果 / 方块 / 云游）
// 与仙门灵池祝福子系统统一挂载。
const createActivityHandlers = require("./activity_handlers");
activityMinigames = createActivityHandlers({
  store: store,
  config: config,
  proto: proto,
  addItem: addItem,
  consumeItems: consumeItems,
  addRewardPairs: addRewardPairs,
  pickWeighted: pickWeighted,
  itemListObj: itemListObj,
  itemListPush: itemListPush,
  activityState: activityState,
  astData: astData,
  activityInfoPush: activityInfoPush,
  activityRowById: activityRowById,
  activityTypeOf: activityTypeOf,
  activityCommodityIds: activityCommodityIds,
  activityGiftIds: activityGiftIds,
  taskConditionMet: taskConditionMet,
  taskChangedPush: taskChangedPush,
  todayKey: todayKey,
  nextLocalDayStartMs: nextLocalDayStartMs,
  guildState: guildState
});
Object.assign(explicit, activityMinigames.handlers);
Object.assign(explicitResponseNames, activityMinigames.responseNames);

const lowerToName = new Map();
for (const n of Object.keys(proto.byName)) {
  if (n.startsWith("SC")) lowerToName.set(n.toLowerCase(), n);
}

function stripReqSuffix(name) {
  let n = name;
  if (n.endsWith("Request")) n = n.slice(0, n.length - 7);
  n = n.replace(/Req(V\d+)?$/, "");
  n = n.replace(/Resp$/, "");
  return n;
}

function resolveResponseName(reqName) {
  if (explicitResponseNames[reqName]) return explicitResponseNames[reqName];
  if (!reqName.startsWith("CS")) return null;
  const rest = reqName.slice(2);
  const restNoReq = stripReqSuffix(rest);
  const candidates = [
    "SC" + rest,
    "SC" + rest + "Resp",
    "SC" + restNoReq,
    "SC" + restNoReq + "Resp"
  ];
  for (const c of candidates) {
    if (proto.idByName(c) !== null) return c;
  }
  for (const c of candidates) {
    const hit = lowerToName.get(c.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

const AUTO_HUD_SKIP_REQ = {
  CSLogin: 1,
  CSReLogin: 1,
  CSServerListLS: 1,
  CSGetServerList: 1,
  CSPing: 1,
  CSLogoff: 1,
  CSLatency: 1
};

function requestCaptureState(s) {
  return !!(s && typeof s === "object" && s.player && s.items && typeof s.items === "object");
}

function finalizeAutoHudFrames(state, capture, framesIn) {
  const frames = Array.isArray(framesIn) ? framesIn : [];
  if (!capture || !requestCaptureState(state)) return frames;
  if (frames.some(function (f) { return f && f.name === "SCLogoff"; })) return frames;
  const itemDeltas = diffItemCounts(capture.items, itemCountsSnapshot(state));
  if (itemDeltas.length && !frames.some(function (f) { return f && f.name === "SCItemChangeResp"; })) {
    const frame = itemChangeFrame(state.player.roleId, itemDeltas);
    const listIdx = frames.findIndex(function (f) { return f && f.name === "SCItemListResp"; });
    // Client prefers SCItemChangeResp before SCItemListResp (new-tag accuracy);
    // keep frame[0] as the primary response frame for callers/tests.
    if (listIdx > 0) frames.splice(listIdx, 0, frame);
    else frames.push(frame);
  }
  const added = (capture.autoApprentices || []).filter(function (d) {
    return d && (state.apprentices || []).indexOf(d) >= 0;
  });
  if (added.length) {
    const covered = frames.some(function (f) {
      if (!f || f.name !== "SCApprenticeUpdate") return false;
      const ids = ((f.obj && f.obj.Apprentices) || []).map(function (a) { return Number(a && a.Id); });
      return added.every(function (d) { return ids.indexOf(Number(d && d.id)) >= 0; });
    });
    if (!covered) frames.push(autoApprenticeUpdateFrame(state, added));
  }
  const afterCombat = roleCombatMap(state);
  if (combatMapKey(afterCombat) !== capture.combatKey &&
      !frames.some(function (f) { return f && f.name === "SCRoleCombatResp"; })) {
    frames.push({ name: "SCRoleCombatResp", obj: { CombatDic: afterCombat } });
  }
  return frames;
}

function handle(ctx, req) {
  const name = req && req.name;
  if (!name) return [];
  const prevCapture = activeAutoConvertCapture;
  let state = null;
  let capture = null;
  if (!AUTO_HUD_SKIP_REQ[name]) {
    try { state = store.get(); } catch (e) { state = null; }
    if (requestCaptureState(state)) {
      const combat = roleCombatMap(state);
      capture = {
        state: state,
        items: itemCountsSnapshot(state),
        combatKey: combatMapKey(combat),
        autoApprentices: []
      };
      activeAutoConvertCapture = capture;
    }
  }
  const finish = function (frames) {
    activeAutoConvertCapture = prevCapture;
    if (!capture) return frames;
    try {
      return finalizeAutoHudFrames(state, capture, frames);
    } catch (e) {
      return frames;
    }
  };
  if (explicit[name]) {
    try {
      return finish(explicit[name](ctx, req.body) || []);
    } catch (e) {
      activeAutoConvertCapture = prevCapture;
      ctx.log("handler error " + name + ": " + e.message);
      if (ctx && typeof ctx.journal === "function") {
        ctx.journal({ dir: "s2c", req: name, error: "handler: " + e.message });
      }
      return [];
    }
  }
  const respName = resolveResponseName(name);
  if (!respName) {
    activeAutoConvertCapture = prevCapture;
    ctx.log("no response mapping for " + name);
    if (ctx && typeof ctx.journal === "function") {
      ctx.journal({ dir: "s2c", req: name, error: "no-response-mapping" });
    }
    return [];
  }
  return finish([{ name: respName, obj: {} }]);
}

function isExplicit(name) {
  return Object.prototype.hasOwnProperty.call(explicit, name);
}

store.setAfterSaveHook(function () {
  if (guildRegistry) persistGuildRegistry();
});

module.exports = {
  handle,
  tick,
  resolveResponseName,
  explicitResponseNames,
  isExplicit,
  explicit,
  NONCE,
  buildDiscipleFromConfig,
  discipleConfigById,
  apprenticeObj,
  recruitDeadlineForOutput,
  recruitCandidateNameKey,
  recruitCandidateAttrSignature,
  normalizeRecruitSchedule,
  syncRecruitCandidates: syncRecruitCandidates,
  sanitizeRecruitPoolDuplicates: sanitizeRecruitPoolDuplicates,
  SLG_TUNING,
  isSwitchOpen,
  unlockConditionDesc,
  playerCombatScore,
  roleCombatMap,
  playerCombatBreakdown,
  rolePropsObj,
  itemCountsSnapshot,
  diffItemCounts,
  itemChangeFrame,
  hudSnapshot,
  hudDiffFrames,
  combatMapKey,
  settleExpiredBuildings,
  settleBuildingFrames,
  buildingSnapshotMap,
  buildingChangeFrames,
  jingJieRewardedLevels
};
