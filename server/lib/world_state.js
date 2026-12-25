"use strict";
/*
 * Cross-account shared state for MMO-style systems that cannot live in a
 * single player's save: alliance rallies, city assists / garrison, guild help,
 * cross-server throne occupancy, season Dao / exchange data and GVG tasks.
 * Persisted to data/world_state.json.
 */

const fs = require("fs");
const path = require("path");
const paths = require("./paths");

const FILE_PATH = paths.WORLD_STATE_PATH;
let cached = null;
let saveTimer = null;

function defaults() {
  return {
    version: 1,
    nextId: 900001,
    rallies: {},        // armyId -> rally record
    favorites: {},      // roleId -> [targetRoleId]
    assist: {},         // targetRoleId -> [assist army record]
    help: { buildings: {}, daily: {} },
    throne: {
      actId: 1001,
      roundIdx: 1,
      occupyGuildByServer: {}, // serverId -> guildId
      occupyRoleByServer: {},  // serverId -> roleId
      occupancyMs: {},         // serverId -> { winMs, occupyMs }
      notices: {},             // serverId -> notice text
      autoApprove: {},         // roleId -> flag
      offices: {},             // roleId -> { officeId, startMs, endMs, byServer }
      pendingApply: {},        // roleId -> { officeId, applyMs }
      kingRewardTaken: {},     // roleId -> 1
      serverWinTaken: {},      // roleId -> serverId
      scoreRewardTaken: {},    // roleId -> [cfgId]
      history: []
    },
    season: {
      seasonId: 2,
      daoHalls: {},       // roleId -> { daoId, selected: [], unlocked: [], dailyDay, lawCooldownMs }
      selectedDaos: {},   // roleId -> [daoIds]
      laws: {},           // daoId -> { startSec, endSec }
      history: [],
      exchange: {}        // roleId -> [{ sourceItemId, targetItemId, count, recieveCount, startMs, endMs }]
    },
    gvg: {
      tasks: {},          // roleId -> { modules: {} }
      digNodes: {},       // vwid -> { nodeId -> {...} }
      digs: {},           // roleId -> { rewarded: [] }
      alerts: {}
    },
    peakArena: {
      cfgs: {}            // cfgId -> shared registration / records / guess pool
    },
    transfer: {
      timeline: null,     // { actStartTimeMs, actTransferStartTimeMs, actEndTimeMs }
      servers: {},        // serverId -> { autoApprove, julingZhenLvLimit, powerLimit, leftHeadCount, headCountFloor }
      invites: {},        // targetServerId -> roleId -> { roleId, fromServerId, status, updateTimeMs }
      applies: {},        // targetServerId -> roleId -> { roleId, name, serverId, combat, status, rejected, updateTimeMs, headCountType }
      transferred: {}     // roleId -> { roleId, fromServerId, toServerId, timeMs, headCountType }
    },
    bid: {
      nextOrderId: 100001,
      orders: {},         // orderId -> auction order record
      pendingCredit: {}   // roleId -> pending seller proceeds
    },
    redPackets: {
      nextId: 100001,
      packets: {}         // redPacketId -> red packet record
    },
    shareActions: []      // recent share / invite click records
  };
}

function load() {
  if (cached) return cached;
  let raw = null;
  try {
    if (fs.existsSync(FILE_PATH)) raw = JSON.parse(fs.readFileSync(FILE_PATH, "utf8"));
  } catch (e) {
    console.error("[world_state] load failed:", e.message);
  }
  const def = defaults();
  if (!raw || typeof raw !== "object") raw = {};
  cached = Object.assign(def, raw);
  ["rallies", "favorites", "assist"].forEach(function (k) {
    if (!cached[k] || typeof cached[k] !== "object") cached[k] = {};
  });
  if (!cached.help || typeof cached.help !== "object") cached.help = def.help;
  if (!cached.help.buildings || typeof cached.help.buildings !== "object") cached.help.buildings = {};
  if (!cached.help.daily || typeof cached.help.daily !== "object") cached.help.daily = {};
  if (!cached.throne || typeof cached.throne !== "object") cached.throne = def.throne;
  const th = cached.throne;
  ["occupyGuildByServer", "occupyRoleByServer", "occupancyMs", "notices", "autoApprove", "offices",
    "pendingApply", "kingRewardTaken", "serverWinTaken", "scoreRewardTaken"].forEach(function (k) {
    if (!th[k] || typeof th[k] !== "object") th[k] = {};
  });
  if (!Array.isArray(th.history)) th.history = [];
  if (!Number.isFinite(Number(th.actId))) th.actId = 1001;
  if (!Number.isFinite(Number(th.roundIdx))) th.roundIdx = 1;
  if (!cached.season || typeof cached.season !== "object") cached.season = def.season;
  const se = cached.season;
  ["daoHalls", "selectedDaos", "laws", "exchange"].forEach(function (k) {
    if (!se[k] || typeof se[k] !== "object") se[k] = {};
  });
  if (!Array.isArray(se.history)) se.history = [];
  if (!Number.isFinite(Number(se.seasonId))) se.seasonId = 2;
  if (!cached.gvg || typeof cached.gvg !== "object") cached.gvg = def.gvg;
  if (!cached.gvg.tasks || typeof cached.gvg.tasks !== "object") cached.gvg.tasks = {};
  if (!cached.gvg.digNodes || typeof cached.gvg.digNodes !== "object") cached.gvg.digNodes = {};
  if (!cached.gvg.digs || typeof cached.gvg.digs !== "object") cached.gvg.digs = {};
  if (!cached.gvg.alerts || typeof cached.gvg.alerts !== "object") cached.gvg.alerts = {};
  if (!cached.peakArena || typeof cached.peakArena !== "object") cached.peakArena = def.peakArena;
  if (!cached.peakArena.cfgs || typeof cached.peakArena.cfgs !== "object") cached.peakArena.cfgs = {};
  if (!cached.transfer || typeof cached.transfer !== "object") cached.transfer = def.transfer;
  const tr = cached.transfer;
  ["servers", "invites", "applies", "transferred"].forEach(function (k) {
    if (!tr[k] || typeof tr[k] !== "object") tr[k] = {};
  });
  if (!tr.timeline || typeof tr.timeline !== "object") tr.timeline = null;
  if (!cached.bid || typeof cached.bid !== "object") cached.bid = def.bid;
  if (!cached.bid.orders || typeof cached.bid.orders !== "object") cached.bid.orders = {};
  if (!cached.bid.pendingCredit || typeof cached.bid.pendingCredit !== "object") cached.bid.pendingCredit = {};
  if (!(Number(cached.bid.nextOrderId) >= 100001)) cached.bid.nextOrderId = 100001;
  if (!cached.redPackets || typeof cached.redPackets !== "object") cached.redPackets = def.redPackets;
  if (!cached.redPackets.packets || typeof cached.redPackets.packets !== "object") cached.redPackets.packets = {};
  if (!(Number(cached.redPackets.nextId) >= 100001)) cached.redPackets.nextId = 100001;
  if (!Array.isArray(cached.shareActions)) cached.shareActions = [];
  if (!Number.isFinite(Number(cached.nextId))) cached.nextId = 900001;
  return cached;
}

function data() {
  return load();
}

function nextId() {
  const st = load();
  st.nextId = (Number(st.nextId) || 900001) + 1;
  return st.nextId;
}

function saveNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try {
    fs.mkdirSync(path.dirname(FILE_PATH), { recursive: true });
    const tmp = FILE_PATH + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(load(), null, 2), "utf8");
    fs.renameSync(tmp, FILE_PATH);
  } catch (e) {
    console.error("[world_state] save failed:", e.message);
  }
}

function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(function () {
    saveTimer = null;
    saveNow();
  }, 300);
}

module.exports = {
  data: data,
  save: saveSoon,
  saveNow: saveNow,
  nextId: nextId,
  FILE_PATH: FILE_PATH
};
