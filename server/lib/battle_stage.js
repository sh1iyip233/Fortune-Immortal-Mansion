"use strict";
/*
 * Canonical BattleStage (讨伐/推图) state, serialization and offline-hook
 * (挂机收益) settlement.
 *
 * Shared by store.js (defaults / normalizeState / legacy migration),
 * handlers.js (BattleStage protocol responses, stage progression, offline
 * reward claim) and pve_misc.js (boss story / boss stage reward) so every
 * BattleStageStruct and OfflineLimit is produced from one implementation.
 *
 * Units: every timestamp / duration / limit here is in milliseconds, matching
 * the client's BarrierData (LastOfflineUpdate, OfflineDuration, OfflineLimit,
 * OfflineRewards) and proto/messages.proto int64 fields.
 */

const config = require("./config");

const OFFLINE_LIMIT_MS = 12 * 3600 * 1000; // 43,200,000 ms (12 hours)
const DEFAULT_OFFLINE_RATE_MS = 60000;     // barrier_tbbarrier.offline_rate fallback (1 minute per cycle)
const HOUR_MS = 3600 * 1000;

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (fallback || 0);
}

function normalizeTs(now) {
  const n = Number(now);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : Date.now();
}

function ensureBattle(s) {
  if (!s.battle || typeof s.battle !== "object") {
    s.battle = { open: false, stage: 1001, pass: 0 };
  }
  const b = s.battle;
  const stage = Math.floor(num(b.stage, 1001));
  b.stage = stage >= 1001 ? stage : 1001;
  const pass = Math.floor(num(b.pass, 0));
  b.pass = pass >= 1001 ? pass : 0;
  if (!Array.isArray(b.offlineList)) b.offlineList = [];
  if (!Array.isArray(b.bossStory)) b.bossStory = [];
  if (!Array.isArray(b.rewardedBossStageIds)) b.rewardedBossStageIds = [];
  if (!b.hookPassedIds || typeof b.hookPassedIds !== "object" || Array.isArray(b.hookPassedIds)) {
    b.hookPassedIds = {};
  }
  Object.keys(b.hookPassedIds).forEach(function (btKey) {
    const bt = Math.floor(num(btKey, 0));
    const raw = b.hookPassedIds[btKey];
    if (!(bt > 0) || !Array.isArray(raw)) {
      delete b.hookPassedIds[btKey];
      return;
    }
    const seen = new Set();
    const cleaned = [];
    raw.forEach(function (v) {
      const id = Math.floor(num(v, 0));
      if (id > 0 && !seen.has(id)) {
        seen.add(id);
        cleaned.push(id);
      }
    });
    if (cleaned.length) b.hookPassedIds[btKey] = cleaned;
    else delete b.hookPassedIds[btKey];
  });
  if (!b.hookStartTime || typeof b.hookStartTime !== "object" || Array.isArray(b.hookStartTime)) {
    b.hookStartTime = {};
  }
  Object.keys(b.hookStartTime).forEach(function (btKey) {
    const bt = Math.floor(num(btKey, 0));
    const ts = Math.floor(num(b.hookStartTime[btKey], 0));
    if (!(bt > 0) || !(ts > 0)) delete b.hookStartTime[btKey];
    else b.hookStartTime[btKey] = ts;
  });
  return b;
}

// The offline hook only starts once 1-1 is cleared (pass >= 1001 / stage > 1001).
function isHookStarted(s) {
  const b = s && s.battle;
  if (!b || typeof b !== "object") return false;
  return num(b.pass, 0) > 0 || num(b.stage, 0) > 1001;
}

function sanitizeOfflineList(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!raw || typeof raw !== "object") continue;
    const stageId = Math.floor(num(raw.stageId !== undefined ? raw.stageId : raw.BattleStageId, 0));
    const duration = Math.floor(num(raw.duration !== undefined ? raw.duration : raw.OfflineDuration, 0));
    if (!(stageId > 0) || !(duration > 0)) continue;
    const last = out[out.length - 1];
    if (last && last.stageId === stageId) last.duration += duration;
    else out.push({ stageId: stageId, duration: duration });
  }
  return out;
}

// Clamp total accumulated duration to limitMs, preserving the oldest segments
// (so time already banked at the cap is never dropped by later stage passes).
function clampOfflineList(list, limitMs) {
  const max = Math.max(1, Math.floor(num(limitMs, OFFLINE_LIMIT_MS) || OFFLINE_LIMIT_MS));
  const out = [];
  let budget = max;
  for (let i = 0; i < list.length && budget > 0; i++) {
    const e = list[i];
    const d = Math.min(Math.floor(num(e.duration, 0)), budget);
    if (d > 0) out.push({ stageId: e.stageId, duration: d });
    budget -= d;
  }
  return out;
}

// Normalize persisted offline-hook state for a role and migrate legacy saves.
// - Started roles without lastOfflineUpdate fall back to a valid
//   player.lastOffline (0 < t <= now), otherwise start from now.
// - Roles that have not cleared 1-1 keep the hook unstarted (stored as 0/[],
//   serialized with LastOfflineUpdate: now and empty BattleStageOfflineList).
function normalizeOfflineState(s, now) {
  if (!s || typeof s !== "object") return null;
  const b = ensureBattle(s);
  const ts = normalizeTs(now);
  b.offlineList = clampOfflineList(sanitizeOfflineList(b.offlineList), OFFLINE_LIMIT_MS);
  if (!isHookStarted(s)) {
    b.offlineList = [];
    b.lastOfflineUpdate = 0;
    return b;
  }
  let lu = Math.floor(num(b.lastOfflineUpdate, 0));
  if (!(lu > 0) || lu > ts) {
    const plo = Math.floor(num(s.player && s.player.lastOffline, 0));
    lu = (plo > 0 && plo <= ts) ? plo : ts;
  }
  b.lastOfflineUpdate = lu;
  b.open = true;
  return b;
}

// Stage advance (CSFightCheckReq win / CSBattleStagePassReq).
// - First clear (1-1 -> 1-2): start the hook at now with empty history.
// - Later stages: bank the current stage's elapsed time into offlineList
//   (merging an adjacent same-stage entry and clamping total to the 12h cap),
//   then restart the live segment at now.
function advanceOnPass(s, opts) {
  const o = opts || {};
  const now = normalizeTs(o.now);
  const b = ensureBattle(s);
  const prevStageId = Math.floor(num(o.prevStageId, num(b.stage, 1001))) || 1001;
  const passedId = Math.floor(num(o.passedStageId, 0));
  const nextId = Math.floor(num(o.nextStageId, 0)) || (passedId > 0 ? passedId + 1 : num(b.stage, 1001));
  const wasStarted = o.wasStarted !== undefined ? !!o.wasStarted : isHookStarted(s);

  let carriedList = b.offlineList;
  let prevLu = Math.floor(num(b.lastOfflineUpdate, 0));
  if (wasStarted) {
    normalizeOfflineState(s, now);
    carriedList = b.offlineList;
    prevLu = Math.floor(num(b.lastOfflineUpdate, 0));
  }
  if (passedId > 0) b.pass = Math.max(num(b.pass, 0), passedId);
  if (nextId > 0) b.stage = nextId;
  b.open = true;

  if (!wasStarted) {
    b.offlineList = [];
    b.lastOfflineUpdate = now;
    return b;
  }

  let used = 0;
  for (let i = 0; i < carriedList.length; i++) used += carriedList[i].duration;
  const elapsed = (prevStageId > 0 && prevLu > 0 && prevLu <= now) ? (now - prevLu) : 0;
  const add = Math.min(elapsed, Math.max(0, OFFLINE_LIMIT_MS - used));
  if (add > 0) {
    const last = carriedList[carriedList.length - 1];
    if (last && last.stageId === prevStageId) last.duration += add;
    else carriedList.push({ stageId: prevStageId, duration: add });
  }
  b.offlineList = clampOfflineList(sanitizeOfflineList(carriedList), OFFLINE_LIMIT_MS);
  b.lastOfflineUpdate = now;
  return b;
}

function barrierRow(stageId) {
  const id = Math.floor(num(stageId, 0));
  if (!(id > 0)) return null;
  try {
    if (typeof config.barrierRow === "function") {
      const row = config.barrierRow(id);
      if (row) return row;
    }
  } catch (e) {}
  try {
    const rows = config.rawTable("barrier_tbbarrier");
    if (Array.isArray(rows)) {
      return rows.find(function (r) { return Math.floor(num(r && r.id, 0)) === id; }) || null;
    }
  } catch (e) {}
  return null;
}

// Base reward granted per completed offline_rate cycle for a barrier row.
// Client GetRewardMapByRewardId prefers reward_tbnewreward via
// offline_rewards_reward_id and falls back to barrier.offline_rewards; mirror
// that order on the server (all 600 rows match in the 4.6.3.0 tables).
function stageBaseRewards(row) {
  if (!row) return [];
  const rewardId = Math.floor(num(row.offline_rewards_reward_id, 0));
  if (rewardId > 0) {
    try {
      const fromNewReward = config.rewardItems(rewardId);
      if (fromNewReward.length) return fromNewReward;
    } catch (e) {}
  }
  return config.pairsToItems(row.offline_rewards || []);
}

// barrier.offline_rewards2 is an optional per-hour extra reward (empty in all
// 4.6.3.0 rows; kept config-driven so future rows work without code changes).
function stageExtraRewards(row) {
  if (!row) return [];
  return config.pairsToItems(row.offline_rewards2 || []);
}

// barrier.offline_drop_id_reward_id (104503 in every row) points at
// reward_tbnewreward 104503 which is empty (item_id: [], weight: []), and the
// client only uses it for the FSHJ drop-probability preview. No random offline
// drop is granted; if a future table defines a non-empty weighted pool, it is
// still not guessed here to keep output deterministic and config-faithful.

function stageRateMs(row) {
  return Math.max(1, Math.floor(num(row && row.offline_rate, DEFAULT_OFFLINE_RATE_MS) || DEFAULT_OFFLINE_RATE_MS));
}

// Build the chronological idle segments: completed offlineList entries plus
// the live segment of the current stage, total clamped to OFFLINE_LIMIT_MS.
function collectIdleSegments(s, now) {
  const ts = normalizeTs(now);
  normalizeOfflineState(s, ts);
  if (!isHookStarted(s)) {
    return { started: false, segments: [], totalMs: 0 };
  }
  const b = ensureBattle(s);
  const raw = [];
  (b.offlineList || []).forEach(function (e) {
    if (e && e.stageId > 0 && e.duration > 0) raw.push({ stageId: e.stageId, duration: e.duration });
  });
  const liveStage = Math.floor(num(b.stage, 1001)) || 1001;
  const liveStart = Math.floor(num(b.lastOfflineUpdate, ts)) || ts;
  const liveDur = Math.max(0, ts - liveStart);
  if (liveDur > 0) raw.push({ stageId: liveStage, duration: liveDur });

  const segments = [];
  let budget = OFFLINE_LIMIT_MS;
  for (let i = 0; i < raw.length && budget > 0; i++) {
    const d = Math.min(Math.floor(raw[i].duration), budget);
    if (d > 0) segments.push({ stageId: raw[i].stageId, duration: d });
    budget -= d;
  }
  return { started: true, segments: segments, totalMs: OFFLINE_LIMIT_MS - budget };
}

// Compute total rewards across stage segments using each segment's barrier
// rate/reward while carrying the sub-cycle remainder into the next segment
// (e.g. 1001 40s + 1002 30s = 70s -> one 1002 cycle).
function computeOfflineRewards(segments) {
  const merged = new Map();
  let carryMs = 0;
  (segments || []).forEach(function (seg) {
    const dur = Math.max(0, Math.floor(num(seg && seg.duration, 0)));
    if (!(dur > 0)) return;
    const row = barrierRow(seg.stageId);
    const rate = stageRateMs(row);
    const avail = carryMs + dur;
    const cycles = Math.floor(avail / rate);
    carryMs = avail - cycles * rate;
    if (cycles > 0) {
      stageBaseRewards(row).forEach(function (it) {
        const total = it.ItemNum * cycles;
        if (it.ItemId > 0 && total > 0) {
          merged.set(it.ItemId, (merged.get(it.ItemId) || 0) + total);
        }
      });
      const extra = stageExtraRewards(row);
      const hourCycles = Math.floor(dur / HOUR_MS);
      if (extra.length && hourCycles > 0) {
        extra.forEach(function (it) {
          const total = it.ItemNum * hourCycles;
          if (it.ItemId > 0 && total > 0) {
            merged.set(it.ItemId, (merged.get(it.ItemId) || 0) + total);
          }
        });
      }
    }
  });
  const out = [];
  merged.forEach(function (count, itemId) {
    if (itemId > 0 && count > 0) out.push({ ItemId: itemId, ItemNum: count });
  });
  return out;
}

// Inspect pending offline rewards without mutating timers.
function previewOfflineRewards(s, now) {
  const collected = collectIdleSegments(s, now);
  const rewards = collected.started ? computeOfflineRewards(collected.segments) : [];
  return { rewards: rewards, totalMs: collected.totalMs, segments: collected.segments };
}

// Clear the hook history after a successful claim and restart from now.
function resetOfflineAfterClaim(s, now) {
  const ts = normalizeTs(now);
  const b = ensureBattle(s);
  b.offlineList = [];
  b.lastOfflineUpdate = ts;
  if (s.player && typeof s.player === "object") s.player.lastOffline = ts;
  return b;
}

// Canonical BattleStageStruct serializer used by every SC* response and push.
function buildInfo(s, now) {
  if (!s || typeof s !== "object") return {};
  const ts = normalizeTs(now);
  normalizeOfflineState(s, ts);
  const b = ensureBattle(s);
  const started = isHookStarted(s);
  const offlineList = started
    ? clampOfflineList(b.offlineList || [], OFFLINE_LIMIT_MS).map(function (e) {
        return { BattleStageId: e.stageId, OfflineDuration: e.duration };
      })
    : [];
  const lastUpdate = started ? Math.floor(num(b.lastOfflineUpdate, ts)) : ts;
  const pass = Math.floor(num(b.pass, 0));
  const passedIds = {};
  Object.keys(b.hookPassedIds || {}).forEach(function (btKey) {
    const bt = Math.floor(num(btKey, 0));
    const list = b.hookPassedIds[btKey];
    if (bt > 0 && Array.isArray(list) && list.length) {
      passedIds[bt] = { BattleStageId: list.slice() };
    }
  });
  return {
    CurBattleStageId: Math.floor(num(b.stage, 1001)) || 1001,
    BattleStageOfflineList: offlineList,
    PassBattleStageId: pass,
    LastOfflineUpdate: lastUpdate,
    BossStory: Array.isArray(b.bossStory) ? b.bossStory.map(Number) : [],
    RewardedBossStageId: Array.isArray(b.rewardedBossStageIds) ? b.rewardedBossStageIds.map(Number) : [],
    PassedIds: passedIds,
    ReceivedMaxChapterId: Math.floor(num(b.receivedMaxChapterId, 0))
  };
}

module.exports = {
  OFFLINE_LIMIT_MS: OFFLINE_LIMIT_MS,
  DEFAULT_OFFLINE_RATE_MS: DEFAULT_OFFLINE_RATE_MS,
  ensureBattle: ensureBattle,
  isHookStarted: isHookStarted,
  normalizeOfflineState: normalizeOfflineState,
  advanceOnPass: advanceOnPass,
  barrierRow: barrierRow,
  stageRateMs: stageRateMs,
  stageBaseRewards: stageBaseRewards,
  stageExtraRewards: stageExtraRewards,
  collectIdleSegments: collectIdleSegments,
  computeOfflineRewards: computeOfflineRewards,
  previewOfflineRewards: previewOfflineRewards,
  resetOfflineAfterClaim: resetOfflineAfterClaim,
  buildInfo: buildInfo
};
