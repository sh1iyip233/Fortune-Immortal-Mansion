"use strict";
/*
 * Per-account / per-role JSON persistence for the multi-account server.
 *
 * Uses AsyncLocalStorage so store.get() / store.save() automatically resolve
 * the active role's save file (saves/u_<userId>_s_<serverId>.json) from any
 * existing handler code without threading state through 6000+ lines.
 *
 * The legacy single-player file data/save.json is kept untouched as a
 * read-only backup (only read by loadLegacy() for the /panels fallback).
 */

const fs = require("fs");
const path = require("path");
const { AsyncLocalStorage } = require("async_hooks");
const config = require("./config");
const paths = require("./paths");
const battleStage = require("./battle_stage");

const DATA_DIR = paths.DATA_DIR;
const SAVE_PATH = paths.LEGACY_SAVE_PATH; // legacy backup, never written here
const SAVES_DIR = paths.SAVES_DIR;
const ROLE_SEQ_PATH = paths.ROLE_SEQ_PATH;

const SERVER_NAMES = { 1: "造化初开", 2: "仙途问道" };

const DAILY_TASK_IDS = [1201, 1204, 1216, 1206, 1219];
const CHAPTER_101_TASKS = [32101, 32102, 32103, 32105, 32107, 32108];
const START_CHAPTER_ID = 101;
const INITIAL_HIDDEN_TASK_ID = 2300001;
const GROWTH_TASK_IDS = [20501, 20502, 20503, 20504, 20505, 300001, 303001, 303002];
const MAX_BUILDING_LEVEL = 33;
const MAX_REALM = 33;
const MAX_APPRENTICES = 6;

const als = new AsyncLocalStorage();
const cache = new Map(); // saveKey -> { state, filePath }
let legacyCache = null;

function sandboxMode() {
  return process.env.ZH_SANDBOX_MODE === "1";
}

function atomicWriteJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + "." + process.pid + "." + Date.now() + ".tmp";
  const payload = JSON.stringify(obj, null, 2);
  fs.writeFileSync(tmp, payload, "utf8");
  // Windows 上目标文件偶尔被安全软件/索引器短暂占用导致 rename EPERM；
  // 重试几次并回退到覆盖写入，避免一次失败就丢失整轮进度。
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (e) {
      if (attempt === 3) {
        try {
          fs.writeFileSync(filePath, payload, "utf8");
          try { fs.unlinkSync(tmp); } catch (e2) {}
          return;
        } catch (e3) {
          try { fs.unlinkSync(tmp); } catch (e4) {}
          throw e3;
        }
      }
    }
  }
}

function parseSaveKey(saveKey) {
  const m = /^u_(\d+)_s_(\d+)$/.exec(String(saveKey || ""));
  if (!m) return null;
  const userId = Number(m[1]);
  const serverId = Number(m[2]);
  if (!Number.isFinite(userId) || !Number.isFinite(serverId) || userId <= 0 || serverId <= 0) {
    return null;
  }
  return { userId: userId, serverId: serverId };
}

function savePathFor(saveKey) {
  const parsed = parseSaveKey(saveKey);
  if (!parsed) return null;
  return path.join(SAVES_DIR, "u_" + parsed.userId + "_s_" + parsed.serverId + ".json");
}

// ---------------------------------------------------------------------------
// Defaults (clean newbie state by default; legacy sandbox when ZH_SANDBOX_MODE=1)
// ---------------------------------------------------------------------------

function cleanStarterItems() {
  // Modest realistic starter resources (NOT the old 300k/1M sandbox amounts).
  return {
    "1": 100,
    "2": 100,
    "3": 2000,
    "4": 500,
    "6": 200,
    "57": 50,
    "15": 100
  };
}

function sandboxItems() {
  // 3 = 灵石, 4 = 灵木, 6 = 兽骨, 57 = 云铁, 70 = 抽卡券; extra ids keep tabs populated.
  return {
    "1": 100,
    "2": 3000,
    "3": 300000,
    "4": 30000,
    "6": 30000,
    "57": 600,
    "8": 10,
    "12": 10,
    "15": 200,   // 行军体力 (slg_energy_max)
    "16": 10,
    "42": 1,
    "90001": 20,
    "90002": 5,
    "90003": 5,
    "2727": 1,
    "621": 5, "622": 5, "630": 5, "631": 5, "632": 5, "671": 5, "681": 5, "691": 5,
    "699": 10, "700": 10, "80001": 20,
    "13": 5, "1015": 3, "1016": 3,
    "38": 2,
    "1901": 5000
  };
}

function defaultItems() {
  return sandboxMode() ? sandboxItems() : cleanStarterItems();
}

function cleanBuildings(now) {
  // Seed from constant_tbconstant.initial_buildings (1001, 2001, 75001) at Lv1.
  // Keep 16001 (斗法台) strictly in sandboxBuildings().
  const ids = (config.initialBuildings && config.initialBuildings()) || [1001, 2001, 75001];
  return ids.map(function (id, i) {
    return { id: id, level: 1, lastCollect: now, upgradeEnd: 0, clickCount: 0, order: i, fairys: [], apprentices: [], modules: {} };
  });
}

function sandboxBuildings(now) {
  // Seed from constant_tbconstant.initial_buildings plus 斗法台 (16001).
  return [1001, 2001, 75001, 16001].map(function (id, i) {
    return { id: id, level: 1, lastCollect: now, upgradeEnd: 0, clickCount: 0, order: i, fairys: [], apprentices: [] };
  });
}

function defaultBuildings(now) {
  return sandboxMode() ? sandboxBuildings(now) : cleanBuildings(now);
}

function defaultFairies() {
  // The clean start includes the protagonist fairy (81000, isMajor=1) so the
  // fairy / gear systems are reachable from a brand-new account.
  return [{ cfgId: 81000, level: 1, star: 0, starStage: 0 }];
}

function defaultGears() {
  // Four starter gear pieces (slots 1..4) are part of the opening kit.
  // Gear enhance levels are 0-based to match fairygear_tbfairygearenhance rows
  // and the client FairyGearVO.Enhance lookup.
  return [700201, 700202, 700203, 700204].map(function (cfgId, i) {
    return { uid: i + 1, cfgId: cfgId, level: 0, star: 0, stage: 0, fairyCfgId: 0 };
  });
}

function defaultArtifacts() {
  // Starter artifact so the artifact panel has a real, config-backed entry.
  return [{ cfgId: 904001, star: 1, starStage: 0 }];
}

function defaultPets(now) {
  return [{
    petId: 1,
    level: 1,
    realm: 1,
    contracted: true,
    favorability: 0,
    contractCount: 1,
    capturedAt: now,
    refine: {},
    power: 0
  }];
}

function starterApprentice(now) {
  // Original opening storyline leaves the sect with disciples; the first
  // chapter task 32107 requires assigning one to the spirit mine (building 3001).
  return {
    id: 1001,
    configId: 1,
    name: "弟子·青",
    realm: 0,
    exp: 0,
    age: 18,
    lifetime: 100,
    buildingId: 0,
    createTime: now,
    potential: 0,
    produce: 0,
    manage: 0,
    outdoor: 0,
    ability: 0,
    species: 1
  };
}

function defaultApprentices(now) {
  // Clean accounts receive the storyline disciples through the official
  // 灵池 level-up rewards (items 11107/11109 auto_type=4); sandbox keeps its
  // legacy placeholder row for old tests.
  return sandboxMode() ? [starterApprentice(now)] : [];
}

function sandboxMails(now) {
  return [
    {
      mailUid: 1,
      channel: 1,
      mailType: 1,
      senderId: 0,
      senderName: "天道",
      readStatus: 0,
      attachStatus: 0,
      delStatus: 0,
      title: "初入仙府",
      content: "道友初入造化仙府，特赠薄礼，愿道途顺遂。",
      attachments: { "3": 5000, "4": 500 },
      createTime: now,
      expireTime: now + 30 * 86400 * 1000
    },
    {
      mailUid: 2,
      channel: 1,
      mailType: 1,
      senderId: 0,
      senderName: "仙府执事",
      readStatus: 0,
      attachStatus: 0,
      delStatus: 0,
      title: "开服贺礼",
      content: "感谢道友入驻造化仙府，奉上灵石与灵玉，望早日登仙。",
      attachments: { "3": 20000, "4": 2000 },
      createTime: now,
      expireTime: now + 30 * 86400 * 1000
    },
    {
      mailUid: 3,
      channel: 2,
      mailType: 2,
      senderId: 0,
      senderName: "仙盟",
      readStatus: 0,
      attachStatus: 0,
      delStatus: 0,
      title: "仙盟问候",
      content: "盟主向各位道友问好，同心协力，共证大道。",
      attachments: {},
      createTime: now,
      expireTime: now + 30 * 86400 * 1000
    },
    {
      mailUid: 4,
      channel: 3,
      mailType: 3,
      senderId: 0,
      senderName: "战报",
      readStatus: 0,
      attachStatus: 0,
      delStatus: 0,
      title: "初战告捷",
      content: "道友初次出城历练，斩妖除魔，特此记录。",
      attachments: { "3": 3000 },
      createTime: now,
      expireTime: now + 30 * 86400 * 1000
    }
  ];
}

function defaultMails(now) {
  return sandboxMode() ? sandboxMails(now) : [];
}

function cleanStarterTasks(now) {
  // Seed chapter 101 + daily tasks + ONLY the initial active hidden tutorial task (2300001).
  // Never seed 2310002 (return-player, relogin_guide=2) or multiple hidden tasks together.
  return CHAPTER_101_TASKS.map(function (id, i) {
    return { taskId: id, progress: 0, status: 0, createTime: now, expiredTime: 0, order: i };
  }).concat(DAILY_TASK_IDS.map(function (id, i) {
    return { taskId: id, progress: 0, status: 0, createTime: now, expiredTime: 0, order: 100 + i };
  })).concat(GROWTH_TASK_IDS.map(function (id, i) {
    return { taskId: id, progress: 0, status: 0, createTime: now, expiredTime: 0, order: 200 + i };
  })).concat([
    { taskId: INITIAL_HIDDEN_TASK_ID, progress: 0, status: 0, createTime: now, expiredTime: 0, order: 400 },
    { taskId: 40001, progress: 0, status: 0, createTime: now, expiredTime: 0, order: 500 }
  ]);
}

function sandboxTasks(now) {
  return CHAPTER_101_TASKS.map(function (id, i) {
    return { taskId: id, progress: 1, status: 1, createTime: now, expiredTime: 0, order: i };
  }).concat(DAILY_TASK_IDS.map(function (id, i) {
    return { taskId: id, progress: 1, status: 1, createTime: now, expiredTime: 0, order: 100 + i };
  }));
}

function defaultTasks(now) {
  return sandboxMode() ? sandboxTasks(now) : cleanStarterTasks(now);
}

function defaultMine(now) {
  return {
    blocks: {},
    molds: [],
    depth: 0,
    depthEnd: 120,
    tieGaoMax: 60,
    tieGaoAt: now,
    freeDay: "",
    freeLeft: {},
    seed: Math.floor(Math.random() * 0x7fffffff)
  };
}

function defaultPlayer(opts) {
  const o = opts || {};
  const now = Date.now();
  const sb = sandboxMode();
  const userId = Number(o.userId) || 1;
  const roleId = Number(o.roleId) || 1;
  const serverId = Number(o.serverId) || 1;
  const name = (o.name && String(o.name).trim())
    ? String(o.name).trim().slice(0, 16)
    : (sb ? "道友" : ("仙尊" + roleId));
  return {
    userId: userId,
    roleId: roleId,
    serverId: serverId,
    name: name,
    // Client PlayerData.RoleInfo derives ProfessionId from Sex
    // (ESex: Unknown=-1, Female=0, Male=1); use Unknown(-1) so a brand-new
    // role keeps ProfessionId=0 and triggers CSSelectProfessionReq/guide.
    sex: sb ? 1 : -1,
    professionId: sb ? 1 : 0,
    level: 1,
    realm: 1,
    combot: 0,
    createTime: now,
    lastOffline: now
  };
}

function defaults(opts) {
  const o = opts || {};
  const now = Date.now();
  const sb = sandboxMode();
  const userId = Number(o.userId) || 1;
  const roleId = Number(o.roleId) || 1;
  const serverId = Number(o.serverId) || 1;
  const today = new Date().toISOString().slice(0, 10);
  const state = {
    version: 2,
    createdAt: now,
    lastLogin: 0,
    player: defaultPlayer({ userId: userId, roleId: roleId, serverId: serverId, name: o.name }),
    radar: { level: 1, finishedTaskCnt: 0 },
    td: { passed: [], dispatch: {}, chests: {} },
    arena: {
      score: 1000,
      rank: 1,
      attacks: 5,
      wins: 0,
      window: { cfgId: 1001, prepareMs: 0, pkBeginMs: 0, showBeginMs: 0, endMs: 0, previewCfgId: 1002 },
      cfgs: {}
    },
    slg: {
      worldId: 1,
      seasonId: 1,
      x: 15,
      y: 15,
      hp: 100,
      homeX: 15,
      homeY: 15,
      energyAt: now,
      freeEnergyClaimed: {},
      armies: []
    },
    items: defaultItems(),
    buildings: defaultBuildings(now),
    fairies: defaultFairies(),
    gears: defaultGears(),
    artifacts: defaultArtifacts(),
    pets: defaultPets(now),
    apprentices: defaultApprentices(now),
    buildingApprentices: [],
    buildingLastCreateTime: 0,
    discipleRefreshDay: "",
    discipleRefreshCount: 0,
    mails: defaultMails(now),
    tasks: defaultTasks(now),
    mine: defaultMine(now),
    chapterId: START_CHAPTER_ID,
    chapterReceived: {},
    battle: { open: false, stage: 1001, pass: 0, lastOfflineUpdate: 0, offlineList: [], hookPassedIds: {}, hookStartTime: {} },
    shopBought: {},
    shopRefresh: {},
    delegation: { infos: [] },
    guild: null,
    sevenSign: {},
    battlePass: { exp: 0, claimed: [] },
    fightQueue: { energy: 100, last: now },
    bookmarks: [],
    extras: {},
    kvStorage: {},
    guide: {},
    shentong: { list: [], equipped: [0, 0, 0, 0] },
    generalEvents: { passed: [] },
    prestige: { value: 0, maxValue: 0, taskGroupId: 1001, boxRewardTime: 0 },
    technology: { nodes: {}, stages: {} },
    soldierTrain: {},
    soldiersTrained: {},
    worldMonsterKills: {},
    counters: { draws: 0, recruits: 0, linggen: 0, recruitOrReject: 0, arenaBattles: 0, radar: 0, worldMonsters: 0, guildDonate: 0, guildTechDonate: 0, soldiers: 0, xianzhou: 0, loginDays: 1, speedUpMs: 0, staminaSpent: 0, guildHelpCount: 0, bossBattleCount: 0, rallyMonsterWins: 0, itemSpent: {} },
    dailyResetDay: today,
    dailyMailDay: "",
    dailyNews: { likes: {}, liked: {} },
    social: { likeCount: 0, lastSync: 0 },
    redPacket: { day: "", count: 0, last: 0 },
    events: { passed: [] },
    gvgBoss: {},
    giftBought: {},
    fairyLotterySum: 0,
    recharge: {
      history: {}, daily: {}, weekly: {}, monthly: {}, activity: {},
      day: today, week: "", month: "",
      firstRewards: {}, recentOrders: {}, lastUpdate: 0
    },
    couple: { partnerRoleId: 0, partnerName: "", startTime: 0, progress: 0, invites: [], receivedInvites: [], gifts: [], mutualAidCount: 0, sendGiftCount: 0, helpMutualAidCount: 0, divorceStatus: 0, divorceCount: 0, title: 0, recivedRewards: [], boat: {}, lastGiftTime: 0, lastAidTime: 0 },
    chat: { messages: [], nextId: 1 },
    world: { rallies: {}, garrisons: {}, seasonId: 1, seasonScore: 0, crossGvg: {} },
    activities: {}
  };
  if (sb) {
    state.lastLogin = now;
    state.dailyResetDay = today;
    state.tasksSeeded = true;
    state.dailyTasksSeeded = true;
    state.growthTasksSeeded = true;
    state.growthTasksFixed = true;
    state.dailyTasksFixed = true;
    state.tdPassedFixed = true;
    state.battleStageFixed = true;
    state.mailsSeededV2 = true;
    state.bagSeededV3 = true;
    state.bagSeededV4 = true;
    state.realmClamped = true;
    state.apprenticeTrimmed = true;
  } else {
    // Legacy migration flags so old single-player backfills never run on clean saves.
    state.tdPassedFixed = true;
    state.battleStageFixed = true;
    state.realmClamped = true;
    state.apprenticeTrimmed = true;
  }
  return state;
}

// ---------------------------------------------------------------------------
// Structural normalization (crash prevention) + sandbox-only legacy backfills
// ---------------------------------------------------------------------------

function normalizeState(state, opts) {
  if (!state || typeof state !== "object") return state;
  const o = opts || {};
  const now = Date.now();
  const sb = sandboxMode();

  if (!state.player || typeof state.player !== "object") {
    state.player = defaultPlayer({
      userId: o.userId,
      roleId: o.roleId,
      serverId: o.serverId
    });
  }
  const p = state.player;
  if (!Number.isFinite(Number(p.realm)) || !Number(p.realm)) p.realm = 1;
  if (!Number.isFinite(Number(p.level)) || !Number(p.level)) p.level = 1;
  if (p.professionId === undefined || p.professionId === null) p.professionId = sb ? 1 : 0;
  if (p.sex === undefined || p.sex === null || p.sex === "" || !Number.isFinite(Number(p.sex))) {
    p.sex = sb ? 1 : -1;
  }
  if (!Number.isFinite(Number(p.realm)) || Number(p.realm) > MAX_REALM) p.realm = MAX_REALM;

  if (!state.radar || typeof state.radar !== "object") state.radar = { level: 1, finishedTaskCnt: 0 };
  if (!Number.isFinite(Number(state.radar.level)) || !Number(state.radar.level)) state.radar.level = 1;
  if (!Number.isFinite(Number(state.radar.finishedTaskCnt))) state.radar.finishedTaskCnt = 0;
  if (!Array.isArray(state.radar.tasks)) state.radar.tasks = [];
  if (!Number.isFinite(Number(state.radar.nextPersistId)) || Number(state.radar.nextPersistId) <= 0) state.radar.nextPersistId = 1;

  if (!state.prestige || typeof state.prestige !== "object") {
    state.prestige = { value: 0, maxValue: 0, taskGroupId: 1001, boxRewardTime: 0 };
  }
  if (!Number.isFinite(Number(state.prestige.value))) state.prestige.value = 0;
  if (!Number.isFinite(Number(state.prestige.maxValue))) state.prestige.maxValue = state.prestige.value;
  if (!Number.isFinite(Number(state.prestige.taskGroupId)) || Number(state.prestige.taskGroupId) <= 0) state.prestige.taskGroupId = 1001;
  if (!Number.isFinite(Number(state.prestige.boxRewardTime))) state.prestige.boxRewardTime = 0;
  if (!state.technology || typeof state.technology !== "object") state.technology = { nodes: {}, stages: {} };
  if (!state.technology.nodes || typeof state.technology.nodes !== "object") state.technology.nodes = {};
  if (!state.technology.stages || typeof state.technology.stages !== "object") state.technology.stages = {};
  if (!state.soldierTrain || typeof state.soldierTrain !== "object") state.soldierTrain = {};
  if (!state.soldiersTrained || typeof state.soldiersTrained !== "object") state.soldiersTrained = {};
  if (!state.worldMonsterKills || typeof state.worldMonsterKills !== "object") state.worldMonsterKills = {};

  if (!state.arena || typeof state.arena !== "object") {
    state.arena = { score: 1000, rank: 1, attacks: 5, wins: 0 };
  }
  if (!state.arena.window || typeof state.arena.window !== "object") {
    state.arena.window = { cfgId: 1001, prepareMs: 0, pkBeginMs: 0, showBeginMs: 0, endMs: 0, previewCfgId: 1002 };
  }
  if (!state.arena.cfgs || typeof state.arena.cfgs !== "object") state.arena.cfgs = {};

  if (!state.td || typeof state.td !== "object") state.td = { passed: [], dispatch: {} };
  if (!Array.isArray(state.td.passed)) state.td.passed = [];
  // Drop legacy placeholder id 1 (real tower stages are 20001..20017).
  state.td.passed = state.td.passed.filter(function (id) { return Number(id) >= 20001; });
  if (!state.td.dispatch || typeof state.td.dispatch !== "object") state.td.dispatch = {};
  if (!state.td.chests || typeof state.td.chests !== "object") state.td.chests = {};

  if (!state.slg || typeof state.slg !== "object") {
    state.slg = { worldId: 1, seasonId: 1, x: 15, y: 15, hp: 100 };
  }
  if (!Number.isFinite(Number(state.slg.worldId))) state.slg.worldId = 1;
  if (!Number.isFinite(Number(state.slg.seasonId))) state.slg.seasonId = 1;
  if (!Number.isFinite(Number(state.slg.x))) state.slg.x = 15;
  if (!Number.isFinite(Number(state.slg.y))) state.slg.y = 15;
  if (!Number.isFinite(Number(state.slg.homeX))) state.slg.homeX = Number(state.slg.x) || 15;
  if (!Number.isFinite(Number(state.slg.homeY))) state.slg.homeY = Number(state.slg.y) || 15;
  if (!Number.isFinite(Number(state.slg.energyAt))) state.slg.energyAt = now;
  if (!state.slg.freeEnergyClaimed || typeof state.slg.freeEnergyClaimed !== "object") {
    state.slg.freeEnergyClaimed = {};
  }
  if (!Array.isArray(state.slg.armies)) state.slg.armies = [];

  if (!state.mine || typeof state.mine !== "object") state.mine = defaultMine(now);
  if (!state.mine.blocks || typeof state.mine.blocks !== "object") state.mine.blocks = {};
  if (!Array.isArray(state.mine.molds)) state.mine.molds = [];
  if (!Number.isFinite(state.mine.seed)) state.mine.seed = Math.floor(Math.random() * 0x7fffffff);
  if (!Number.isFinite(state.mine.depthEnd) || state.mine.depthEnd < 60) state.mine.depthEnd = 120;
  if (!Number.isFinite(state.mine.tieGaoMax) || state.mine.tieGaoMax <= 0) state.mine.tieGaoMax = 60;
  if (!Number.isFinite(state.mine.tieGaoAt)) state.mine.tieGaoAt = now;
  if (!state.mine.freeLeft || typeof state.mine.freeLeft !== "object") state.mine.freeLeft = {};

  if (!state.items || typeof state.items !== "object") state.items = sb ? defaultItems() : {};

  if (!Array.isArray(state.buildings)) state.buildings = defaultBuildings(now);
  state.buildings.forEach(function (b) {
    if (!Array.isArray(b.fairys)) b.fairys = [];
    if (!Array.isArray(b.apprentices)) b.apprentices = [];
    if (!b.modules || typeof b.modules !== "object") b.modules = {};
    if (Number(b.level) > MAX_BUILDING_LEVEL) b.level = MAX_BUILDING_LEVEL;
  });

  if (!Array.isArray(state.fairies)) state.fairies = sb ? defaultFairies() : [];
  if (!Array.isArray(state.gears)) state.gears = sb ? defaultGears() : [];
  // One-time migration: gear enhance levels moved from 1-based (starter 1,
  // first enhance 2) to the client's 0-based row index (starter 0, first
  // enhance 1). Old saves with level 4 become 3 and keep the same attr row.
  if (!state.gearLevelZeroBased) {
    state.gears.forEach(function (g) {
      if (!g || typeof g !== "object") return;
      const lv = Number.isFinite(Number(g.level)) ? Number(g.level) : 1;
      g.level = Math.max(0, lv - 1);
    });
    state.gearLevelZeroBased = true;
  }
  if (!Array.isArray(state.artifacts)) state.artifacts = sb ? defaultArtifacts() : [];
  if (!Array.isArray(state.pets)) state.pets = sb ? defaultPets(now) : [];
  if (!Array.isArray(state.apprentices)) state.apprentices = sb ? defaultApprentices(now) : [];
  if (!Array.isArray(state.buildingApprentices)) state.buildingApprentices = [];
  if (!Number.isFinite(Number(state.buildingLastCreateTime))) state.buildingLastCreateTime = 0;
  if (typeof state.discipleRefreshDay !== "string") state.discipleRefreshDay = "";
  if (!Number.isFinite(Number(state.discipleRefreshCount))) state.discipleRefreshCount = 0;
  // Cleanup for a temporary starter-disciple migration: remove that placeholder
  // so the real 灵池 reward items (11107/11109) convert into official disciples.
  if (state.starterApprenticeGranted) {
    state.apprentices = state.apprentices.filter(function (a) {
      return !(Number(a.id) === 1001 && Number(a.configId) === 1 && !(Array.isArray(a.attrs) && a.attrs.length));
    });
    delete state.starterApprenticeGranted;
  }

  // Dedupe fairy stationing and keep apprentice building links consistent.
  const seenFairy = new Set();
  state.buildings.forEach(function (b) {
    b.fairys = b.fairys.filter(function (f) {
      if (seenFairy.has(f)) return false;
      seenFairy.add(f);
      return true;
    });
  });
  const assignedByBuilding = new Map();
  state.buildings.forEach(function (b) {
    b.apprentices.forEach(function (id) {
      assignedByBuilding.set(Number(id), Number(b.id));
    });
  });
  state.apprentices.forEach(function (a) {
    const bid = assignedByBuilding.get(Number(a.id));
    if (bid) a.buildingId = bid;
    else if (a.buildingId) a.buildingId = 0;
    // Disciple Realm is a TbDiscipleJingjie row id (1001/2001...), not the
    // role realm level, so do not clamp it to MAX_REALM (33).
  });
  if (state.apprentices.length > MAX_APPRENTICES) {
    state.apprentices = state.apprentices.slice(0, MAX_APPRENTICES);
  }

  state.fairies.forEach(function (f) {
    if (Number(f.level) > MAX_REALM) f.level = MAX_REALM;
  });
  state.pets.forEach(function (pet) {
    if (Number(pet.realm) > MAX_REALM) pet.realm = MAX_REALM;
    if (Number(pet.level) > 70) pet.level = 70;
  });

  if (!Array.isArray(state.mails)) state.mails = sb ? defaultMails(now) : [];
  state.mails.forEach(function (m, i) {
    if (!m.mailUid) m.mailUid = Number(m.mailId) || (i + 1);
    if (m.channel === undefined) m.channel = 3;
    if (m.readStatus === undefined) m.readStatus = m.status === 2 ? 1 : 0;
    if (m.attachStatus === undefined) m.attachStatus = m.status === 2 ? 1 : 0;
    if (m.delStatus === undefined) m.delStatus = 0;
  });

  if (!Array.isArray(state.tasks)) state.tasks = defaultTasks(now);
  state.tasks.forEach(function (t) {
    if (!Number.isFinite(Number(t.progress))) t.progress = 0;
    if (!Number.isFinite(Number(t.status))) t.status = 0;
  });

  if (!state.chapterId) state.chapterId = START_CHAPTER_ID;
  if (!state.chapterReceived || typeof state.chapterReceived !== "object") state.chapterReceived = {};
  if (!state.battle || typeof state.battle !== "object") {
    state.battle = { open: false, stage: 1001, pass: 0, lastOfflineUpdate: 0, offlineList: [], hookPassedIds: {}, hookStartTime: {} };
  }
  if (Number(state.battle.stage) < 1001) state.battle.stage = 1001;
  if (Number(state.battle.pass) < 1001) state.battle.pass = 0;
  if (!state.battle.hookPassedIds || typeof state.battle.hookPassedIds !== "object" || Array.isArray(state.battle.hookPassedIds)) {
    state.battle.hookPassedIds = {};
  }
  if (!state.battle.hookStartTime || typeof state.battle.hookStartTime !== "object" || Array.isArray(state.battle.hookStartTime)) {
    state.battle.hookStartTime = {};
  }
  battleStage.normalizeOfflineState(state, now);

  if (!state.shopBought || typeof state.shopBought !== "object") state.shopBought = {};
  if (!state.shopRefresh || typeof state.shopRefresh !== "object") state.shopRefresh = {};
  if (!state.extras || typeof state.extras !== "object") state.extras = {};
  if (state.guild === undefined) state.guild = null;
  if (!Array.isArray(state.bookmarks)) state.bookmarks = [];
  if (!state.guide || typeof state.guide !== "object") state.guide = {};

  // KV storage: canonical field is kvStorage. Migrate legacy `kv` once if needed.
  if (!state.kvStorage || typeof state.kvStorage !== "object") state.kvStorage = {};
  if (state.kv && typeof state.kv === "object") {
    Object.keys(state.kv).forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(state.kvStorage, k)) {
        const e = state.kv[k];
        if (e && typeof e === "object" && e.value !== undefined) {
          state.kvStorage[k] = { value: String(e.value), time: Number(e.time) || 0 };
        } else if (e !== undefined && e !== null) {
          state.kvStorage[k] = { value: String(e), time: 0 };
        }
      }
    });
    delete state.kv;
  }

  if (!state.shentong || typeof state.shentong !== "object") {
    state.shentong = { list: [], equipped: [0, 0, 0, 0] };
  }
  if (!Array.isArray(state.shentong.list)) state.shentong.list = [];
  if (!Array.isArray(state.shentong.equipped) || state.shentong.equipped.length < 4) {
    const eq = Array.isArray(state.shentong.equipped) ? state.shentong.equipped.slice(0, 4).map(function (x) { return Number(x) || 0; }) : [];
    while (eq.length < 4) eq.push(0);
    state.shentong.equipped = eq;
  }

  if (!state.events || typeof state.events !== "object") state.events = {};
  if (!Array.isArray(state.events.passed)) {
    state.events.passed = [];
    Object.keys(state.events).forEach(function (k) {
      const v = state.events[k];
      if (v && typeof v === "object" && v.pass === true && Number(k) > 0) state.events.passed.push(Number(k));
    });
  }
  if (!state.generalEvents || typeof state.generalEvents !== "object") {
    state.generalEvents = { passed: state.events.passed.slice() };
  }
  if (!Array.isArray(state.generalEvents.passed)) {
    state.generalEvents.passed = state.events.passed.slice();
  }

  if (!state.counters || typeof state.counters !== "object") state.counters = {};
  ["draws", "recruits", "linggen", "recruitOrReject", "arenaBattles", "radar", "worldMonsters", "guildDonate", "guildTechDonate", "soldiers", "xianzhou", "loginDays", "limitedChallenge", "speedUpMs", "staminaSpent", "guildHelpCount", "bossBattleCount", "rallyMonsterWins"].forEach(function (ck) {
    if (!Number.isFinite(Number(state.counters[ck]))) state.counters[ck] = 0;
  });
  if (!Number.isFinite(Number(state.counters.loginDays)) || Number(state.counters.loginDays) < 1) state.counters.loginDays = 1;
  if (!state.counters.itemSpent || typeof state.counters.itemSpent !== "object") state.counters.itemSpent = {};

  if (!state.delegation || typeof state.delegation !== "object") state.delegation = { infos: [] };
  if (!Array.isArray(state.delegation.infos)) state.delegation.infos = [];
  if (!state.sevenSign || typeof state.sevenSign !== "object") state.sevenSign = {};
  if (!state.battlePass || typeof state.battlePass !== "object") state.battlePass = { exp: 0, claimed: [] };
  if (!Array.isArray(state.battlePass.claimed)) state.battlePass.claimed = [];
  if (!state.fightQueue || typeof state.fightQueue !== "object") state.fightQueue = { energy: 100, last: now };
  if (!state.dailyNews || typeof state.dailyNews !== "object") state.dailyNews = { likes: {}, liked: {} };
  if (!state.social || typeof state.social !== "object") state.social = { likeCount: 0, lastSync: 0 };

  if (!state.recharge || typeof state.recharge !== "object") state.recharge = {};
  ["history", "daily", "weekly", "monthly", "activity", "firstRewards", "recentOrders"].forEach(function (k) {
    if (!state.recharge[k] || typeof state.recharge[k] !== "object") state.recharge[k] = {};
  });
  if (!Number.isFinite(Number(state.recharge.lastUpdate))) state.recharge.lastUpdate = 0;

  if (!state.couple || typeof state.couple !== "object") state.couple = {};
  if (!Array.isArray(state.couple.invites)) state.couple.invites = [];
  if (!Array.isArray(state.couple.receivedInvites)) state.couple.receivedInvites = [];
  if (!Array.isArray(state.couple.gifts)) state.couple.gifts = [];
  if (!Array.isArray(state.couple.recivedRewards)) state.couple.recivedRewards = [];
  if (!state.couple.boat || typeof state.couple.boat !== "object") state.couple.boat = {};
  if (!Array.isArray(state.couple.shareInvites)) state.couple.shareInvites = [];
  if (!Array.isArray(state.couple.achievements)) state.couple.achievements = [];
  if (!Number.isFinite(Number(state.couple.partnerRoleId))) state.couple.partnerRoleId = 0;

  if (!state.chat || typeof state.chat !== "object") state.chat = { messages: [], nextId: 1 };
  if (!Array.isArray(state.chat.messages)) state.chat.messages = [];
  if (!Number.isFinite(Number(state.chat.nextId)) || Number(state.chat.nextId) < 1) state.chat.nextId = 1;

  if (!state.world || typeof state.world !== "object") state.world = {};
  if (!state.world.rallies || typeof state.world.rallies !== "object") state.world.rallies = {};
  if (!state.world.garrisons || typeof state.world.garrisons !== "object") state.world.garrisons = {};
  if (!state.world.crossGvg || typeof state.world.crossGvg !== "object") state.world.crossGvg = {};
  if (!Number.isFinite(Number(state.world.seasonId))) state.world.seasonId = 1;
  if (!Number.isFinite(Number(state.world.seasonScore))) state.world.seasonScore = 0;

  if (!state.activities || typeof state.activities !== "object") state.activities = {};

  if (sb) {
    // Legacy sandbox behavior (kept only for ZH_SANDBOX_MODE=1).
    if (!state.buildings.some(function (b) { return Number(b.id) === 16001; })) {
      state.buildings.push({
        id: 16001, level: 1, lastCollect: now, upgradeEnd: 0, clickCount: 0,
        order: state.buildings.length, fairys: [], apprentices: []
      });
    }
    if (!state.bagSeededV3) {
      [{ id: 2727, n: 1 }, { id: 621, n: 5 }, { id: 622, n: 5 }, { id: 630, n: 5 }, { id: 631, n: 5 },
       { id: 632, n: 5 }, { id: 671, n: 5 }, { id: 681, n: 5 }, { id: 691, n: 5 }, { id: 699, n: 10 },
       { id: 700, n: 10 }, { id: 13, n: 5 }, { id: 1015, n: 3 }, { id: 1016, n: 3 }, { id: 38, n: 2 }].forEach(function (it) {
        if (!(Number(state.items[it.id]) > 0)) state.items[it.id] = it.n;
      });
      state.bagSeededV3 = true;
    }
    if (!state.bagSeededV4) {
      if (!(Number(state.items["1901"]) > 0)) state.items["1901"] = 5000;
      state.bagSeededV4 = true;
    }
    [{ id: 90001, n: 20 }, { id: 90002, n: 5 }, { id: 90003, n: 5 }].forEach(function (it) {
      if (!(Number(state.items[it.id]) > 0)) state.items[it.id] = it.n;
    });
    [{ id: 8, n: 10 }, { id: 12, n: 10 }, { id: 16, n: 10 }, { id: 42, n: 1 }].forEach(function (it) {
      if (!(Number(state.items[it.id]) > 0)) state.items[it.id] = it.n;
    });
    // Sandbox economy top-ups (disabled unless ZH_SANDBOX_MODE=1).
    if ((Number(state.items["2"]) || 0) < 100000) state.items["2"] = 1000000;
    if ((Number(state.items["1901"]) || 0) < 5000) state.items["1901"] = 200000;
    if (state.items["15"] === undefined) state.items["15"] = 200;
    if ((Number(state.items["15"]) || 0) < 40) state.items["15"] = 200;

    if (!state.mailsSeededV2) {
      const seeded = sandboxMails(now);
      seeded.forEach(function (m) {
        if (!state.mails.some(function (x) { return x.mailUid === m.mailUid; })) state.mails.push(m);
      });
      state.mailsSeededV2 = true;
    }
    if (!state.tasksSeeded) {
      state.tasks.forEach(function (t) {
        if (!t.status) t.status = 1;
        if (!t.progress) t.progress = 1;
      });
      state.tasksSeeded = true;
    }
    if (!state.growthTasksSeeded) {
      const haveG = new Set(state.tasks.map(function (t) { return t.taskId; }));
      GROWTH_TASK_IDS.forEach(function (id, i) {
        if (!haveG.has(id)) {
          state.tasks.push({ taskId: id, progress: 1, status: 1, createTime: now, expiredTime: 0, order: 200 + i });
        }
      });
      state.growthTasksSeeded = true;
    }
    if (!state.growthTasksFixed) {
      const haveG2 = new Set(state.tasks.map(function (t) { return t.taskId; }));
      GROWTH_TASK_IDS.forEach(function (id, i) {
        if (!haveG2.has(id)) {
          state.tasks.push({ taskId: id, progress: 1, status: 1, createTime: now, expiredTime: 0, order: 200 + i });
        }
      });
      state.growthTasksFixed = true;
    }
    if (!state.dailyTasksSeeded) {
      const have = new Set(state.tasks.map(function (t) { return t.taskId; }));
      DAILY_TASK_IDS.forEach(function (id, i) {
        if (!have.has(id)) {
          state.tasks.push({ taskId: id, progress: 1, status: 1, createTime: now, expiredTime: 0, order: 100 + i });
        }
      });
      state.dailyTasksSeeded = true;
    }
    if (!state.dailyTasksFixed) {
      const valid = new Set(DAILY_TASK_IDS);
      state.tasks = state.tasks.filter(function (t) { return t.taskId < 60000 || valid.has(t.taskId); });
      const have0 = new Set(state.tasks.map(function (t) { return t.taskId; }));
      DAILY_TASK_IDS.forEach(function (id, i) {
        if (!have0.has(id)) {
          state.tasks.push({ taskId: id, progress: 1, status: 1, createTime: now, expiredTime: 0, order: 100 + i });
        }
      });
      state.dailyTasksFixed = true;
    }
  }

  if (!Array.isArray(state.tasks)) state.tasks = [];
  if (!state.tasks.some(function (t) { return Number(t.taskId) === 40001; })) {
    state.tasks.push({ taskId: 40001, progress: 0, status: 0, createTime: now, expiredTime: 0, order: 500 });
  }
  // Growth tasks must be delivered to every save (clean and sandbox alike).
  const growthHave = new Set(state.tasks.map(function (t) { return Number(t.taskId); }));
  GROWTH_TASK_IDS.forEach(function (id, i) {
    if (!growthHave.has(id)) {
      state.tasks.push({ taskId: id, progress: 0, status: 0, createTime: now, expiredTime: 0, order: 200 + i });
    }
  });
  // Starter kit migration for older clean saves that were created before the
  // opening fairy/gears/artifact/pet existed.
  if (!state.starterKitGranted) {
    if (!Array.isArray(state.fairies) || !state.fairies.length) state.fairies = defaultFairies();
    if (!Array.isArray(state.gears) || !state.gears.length) state.gears = defaultGears();
    if (!Array.isArray(state.artifacts) || !state.artifacts.length) state.artifacts = defaultArtifacts();
    if (!Array.isArray(state.pets) || !state.pets.length) state.pets = defaultPets(now);
    state.starterKitGranted = true;
  }
  state.tdPassedFixed = true;
  state.battleStageFixed = true;
  state.realmClamped = true;
  state.apprenticeTrimmed = true;
  return state;
}

// ---------------------------------------------------------------------------
// Load / save / per-save context
// ---------------------------------------------------------------------------

function runWithSave(saveKey, fn) {
  if (!parseSaveKey(saveKey)) {
    throw new Error("invalid saveKey: " + saveKey);
  }
  return als.run(String(saveKey), fn);
}

function loadSave(saveKey, initOpts) {
  const parsed = parseSaveKey(saveKey);
  if (!parsed) throw new Error("invalid saveKey: " + saveKey);
  const entry = cache.get(saveKey);
  if (entry) return entry.state;

  const filePath = savePathFor(saveKey);
  if (fs.existsSync(filePath)) {
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const state = JSON.parse(raw);
      normalizeState(state, { userId: parsed.userId, serverId: parsed.serverId, isNew: false });
      cache.set(saveKey, { state: state, filePath: filePath });
      return state;
    } catch (e) {
      console.error("[store] load failed (" + saveKey + "):", e.message);
    }
  }

  const opts = Object.assign({ userId: parsed.userId, serverId: parsed.serverId }, initOpts || {});
  if (!Number(opts.userId)) opts.userId = parsed.userId;
  if (!Number(opts.serverId)) opts.serverId = parsed.serverId;
  if (!Number(opts.roleId)) opts.roleId = allocateRoleId();
  const state = defaults(opts);
  normalizeState(state, { userId: opts.userId, serverId: opts.serverId, isNew: true });
  cache.set(saveKey, { state: state, filePath: filePath });
  try { atomicWriteJson(filePath, state); } catch (e) { console.error("[store] initial save failed:", e.message); }
  return state;
}

function peekSave(saveKey) {
  const parsed = parseSaveKey(saveKey);
  if (!parsed) return null;
  const entry = cache.get(saveKey);
  if (entry) return entry.state;
  const filePath = savePathFor(saveKey);
  if (!fs.existsSync(filePath)) return null;
  try {
    const state = JSON.parse(fs.readFileSync(filePath, "utf8"));
    normalizeState(state, { userId: parsed.userId, serverId: parsed.serverId, isNew: false });
    cache.set(saveKey, { state: state, filePath: filePath });
    return state;
  } catch (e) {
    return null;
  }
}

function hasSave(saveKey) {
  const fp = savePathFor(saveKey);
  if (!fp) return false;
  return cache.has(saveKey) || fs.existsSync(fp);
}

function get() {
  const key = als.getStore();
  if (!key) return null;
  const entry = cache.get(key);
  if (entry) return entry.state;
  const parsed = parseSaveKey(key);
  if (!parsed) return null;
  const filePath = savePathFor(key);
  if (!fs.existsSync(filePath)) return null;
  try {
    const state = JSON.parse(fs.readFileSync(filePath, "utf8"));
    normalizeState(state, { userId: parsed.userId, serverId: parsed.serverId, isNew: false });
    cache.set(key, { state: state, filePath: filePath });
    return state;
  } catch (e) {
    return null;
  }
}

let afterSaveHook = null;

function setAfterSaveHook(fn) {
  afterSaveHook = typeof fn === "function" ? fn : null;
}

function save() {
  const key = als.getStore();
  if (!key) return; // never touch legacy save.json outside a scoped save context
  const entry = cache.get(key);
  if (!entry) return;
  try {
    atomicWriteJson(entry.filePath, entry.state);
  } catch (e) {
    console.error("[store] save failed:", e.message);
  }
  if (afterSaveHook) {
    try { afterSaveHook(entry.state, key); } catch (e) { /* ignore hook errors */ }
  }
}

function loadLegacy() {
  if (legacyCache) return legacyCache;
  try {
    const raw = fs.readFileSync(SAVE_PATH, "utf8");
    const state = JSON.parse(raw);
    if (state && typeof state === "object") {
      normalizeState(state, {
        userId: state.player && state.player.userId,
        serverId: state.player && state.player.serverId,
        isNew: false
      });
      legacyCache = state;
      return legacyCache;
    }
  } catch (e) { /* no legacy save */ }
  return null;
}

// Backwards-compatible alias: read legacy backup only, never overwrite it.
function load() {
  return loadLegacy();
}

function listUserRoles(userId) {
  const uid = Number(userId);
  if (!Number.isFinite(uid) || uid <= 0) return [];
  const roles = [];
  const seen = new Set();

  function addFromState(sid, st) {
    if (!st || !st.player) return;
    const p = st.player;
    const serverId = Number(sid) || Number(p.serverId) || Number(st.serverId) || 1;
    roles.push({
      RoleId: Number(p.roleId) || 0,
      ServerId: serverId,
      LastLoginTime: Number(st.lastLogin || 0),
      ServerGroupName: SERVER_NAMES[serverId] || "单机服",
      Name: p.name || "",
      Icon: "",
      Combot: Number(p.combot) || 0,
      OriginServerId: serverId,
      Level: Number(p.level) || 1
    });
  }

  cache.forEach(function (entry, key) {
    const m = new RegExp("^u_" + uid + "_s_(\\d+)$").exec(key);
    if (m && entry && entry.state) {
      const sid = Number(m[1]);
      seen.add(sid);
      addFromState(sid, entry.state);
    }
  });

  try {
    if (fs.existsSync(SAVES_DIR)) {
      const files = fs.readdirSync(SAVES_DIR);
      const re = new RegExp("^u_" + uid + "_s_(\\d+)\\.json$");
      files.forEach(function (fn) {
        const m = re.exec(fn);
        if (!m) return;
        const sid = Number(m[1]);
        if (seen.has(sid)) return;
        seen.add(sid);
        const fp = path.join(SAVES_DIR, fn);
        try {
          const st = JSON.parse(fs.readFileSync(fp, "utf8"));
          normalizeState(st, { userId: uid, serverId: sid, isNew: false });
          cache.set("u_" + uid + "_s_" + sid, { state: st, filePath: fp });
          addFromState(sid, st);
        } catch (e) { /* skip corrupt save */ }
      });
    }
  } catch (e) { /* no saves dir yet */ }

  roles.sort(function (a, b) {
    if (b.LastLoginTime !== a.LastLoginTime) return b.LastLoginTime - a.LastLoginTime;
    return a.ServerId - b.ServerId;
  });
  return roles;
}

function listSaveKeys() {
  const out = [];
  try {
    if (fs.existsSync(SAVES_DIR)) {
      fs.readdirSync(SAVES_DIR).forEach(function (fn) {
        if (!/^u_\d+_s_\d+\.json$/.test(fn)) return;
        const fp = path.join(SAVES_DIR, fn);
        let mtime = 0;
        try { mtime = fs.statSync(fp).mtimeMs || 0; } catch (e) {}
        out.push({ key: fn.slice(0, -5), mtime: mtime });
      });
    }
  } catch (e) {}
  out.sort(function (a, b) { return b.mtime - a.mtime; });
  return out.map(function (x) { return x.key; });
}

function allocateRoleId() {
  let next = 10001;
  try {
    if (fs.existsSync(ROLE_SEQ_PATH)) {
      const seq = JSON.parse(fs.readFileSync(ROLE_SEQ_PATH, "utf8"));
      const n = Number(seq && seq.nextRoleId);
      if (Number.isFinite(n) && n >= 10001) next = Math.floor(n);
    }
  } catch (e) { /* use default */ }
  try {
    if (fs.existsSync(SAVES_DIR)) {
      fs.readdirSync(SAVES_DIR).forEach(function (fn) {
        if (!/\.json$/.test(fn)) return;
        try {
          const st = JSON.parse(fs.readFileSync(path.join(SAVES_DIR, fn), "utf8"));
          const rid = Number(st && st.player && st.player.roleId);
          if (Number.isFinite(rid) && rid >= next) next = Math.floor(rid) + 1;
        } catch (e) {}
      });
    }
  } catch (e) {}
  const id = next;
  try { atomicWriteJson(ROLE_SEQ_PATH, { nextRoleId: id + 1 }); } catch (e) {}
  return id;
}

function resetDailyIfNeeded(s) {
  const today = new Date().toISOString().slice(0, 10);
  if (s.dailyResetDay === today) return;
  const daily = new Set(DAILY_TASK_IDS);
  (s.tasks || []).forEach(function (t) {
    if (daily.has(Number(t.taskId))) {
      if (sandboxMode()) {
        t.status = 1;
        t.progress = 1;
      } else {
        t.status = 0;
        t.progress = 0;
      }
    }
  });
  s.dailyResetDay = today;
}

function touchLogin() {
  const s = get();
  if (!s) return null;
  s.lastLogin = Date.now();
  if (s.player) s.player.lastOffline = s.player.lastOffline || s.lastLogin;
  resetDailyIfNeeded(s);
  save();
  return s;
}

module.exports = {
  load,
  loadLegacy,
  save,
  setAfterSaveHook,
  get,
  touchLogin,
  runWithSave,
  loadSave,
  hasSave,
  listUserRoles,
  allocateRoleId,
  peekSave,
  listSaveKeys,
  parseSaveKey,
  savePathFor,
  SERVER_NAMES,
  SAVE_PATH,
  DATA_DIR,
  SAVES_DIR,
  DAILY_TASK_IDS,
  INITIAL_HIDDEN_TASK_ID,
  sandboxMode
};
