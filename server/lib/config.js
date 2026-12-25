"use strict";
/* Read-only access to the official 4.6.3.0 config tables used by the server. */

const fs = require("fs");
const path = require("path");
const paths = require("./paths");

const BASE = paths.CONFIG_TABLES_DIR;
const FILES = {
  fangshi_tbfangshimain: path.join(BASE, "fangshi_tbfangshimain.json"),
  fangshi_tbfangshiwares: path.join(BASE, "fangshi_tbfangshiwares.json"),
  fairygear_tbfairygear: path.join(BASE, "fairygear_tbfairygear.json"),
  fairygear_tbfairygearenhance: path.join(BASE, "fairygear_tbfairygearenhance.json"),
  fairygear_tbfairygearforge: path.join(BASE, "fairygear_tbfairygearforge.json"),
  new_artifact_tbnewartifact: path.join(BASE, "new_artifact_tbnewartifact.json"),
  new_artifact_star_tbnewartifactstar: path.join(BASE, "new_artifact_star_tbnewartifactstar.json"),
  pet_tbpetrealm: path.join(BASE, "pet_tbpetrealm.json"),
  pet_tbpetrefine: path.join(BASE, "pet_tbpetrefine.json"),
  pet_tbpetrefinedrop: path.join(BASE, "pet_tbpetrefinedrop.json"),
  pet_tbpetconstant: path.join(BASE, "pet_tbpetconstant.json"),
  slg_res_tbslgres: path.join(BASE, "slg_res_tbslgres.json"),
  slg_res_tbslgmonster: path.join(BASE, "slg_res_tbslgmonster.json"),
  slg_map_tbslgmap: path.join(BASE, "slg_map_tbslgmap.json"),
  activity_control_tbactivityopen: path.join(BASE, "activity_control_tbactivityopen.json"),
  seven_reward_tbsevenreward: path.join(BASE, "seven_reward_tbsevenreward.json"),
  gvg_delegation_tbgvgdelegationtask: path.join(BASE, "gvg_delegation_tbgvgdelegationtask.json"),
  gvg_delegation_tbgvgdelegationpool: path.join(BASE, "gvg_delegation_tbgvgdelegationpool.json"),
  gvg_doufa_tbgvgdoufa: path.join(BASE, "gvg_doufa_tbgvgdoufa.json"),
  mine_tbmineconstant: path.join(BASE, "mine_tbmineconstant.json"),
  mine_tbmineoreconfig: path.join(BASE, "mine_tbmineoreconfig.json"),
  mine_tbmineslotconfig: path.join(BASE, "mine_tbmineslotconfig.json"),
  mine_tbminemoldconfig: path.join(BASE, "mine_tbminemoldconfig.json"),
  reward_tbnewreward: path.join(BASE, "reward_tbnewreward.json"),
  guildconstant_tbguildconstant: path.join(BASE, "guildconstant_tbguildconstant.json"),
  guild_tbguild: path.join(BASE, "guild_tbguild.json"),
  guild_tech_node_tbguildtechnode: path.join(BASE, "guild_tech_node_tbguildtechnode.json"),
  guild_tech_level_tbguildtechlevel: path.join(BASE, "guild_tech_level_tbguildtechlevel.json"),
  guild_tech_tab_tbguildtechtab: path.join(BASE, "guild_tech_tab_tbguildtechtab.json"),
  guild_position_tbguildposition: path.join(BASE, "guild_position_tbguildposition.json"),
  gvg_boss_activity: path.join(BASE, "gvg_alliance_boss_tbguildbossactivity.json"),
  gvg_boss_difficulty: path.join(BASE, "gvg_alliance_boss_tbguildbossdifficulty.json"),
  gvg_boss_rank: path.join(BASE, "gvg_alliance_boss_tbguildbossrank.json"),
  gvg_boss_donation: path.join(BASE, "gvg_alliance_boss_tbguildbossdonation.json"),
  guild_lingchi_level: path.join(BASE, "guild_lingchi_level_tbguildlingchilevel.json"),
  general_event: path.join(BASE, "general_event_tbgeneraleventtable.json"),
  tower_stage: path.join(BASE, "tower_defense_tbtdstage.json"),
  task_tbtask: path.join(BASE, "task_tbtask.json"),
  task_tbdailytaskchest: path.join(BASE, "task_tbdailytaskchest.json"),
  task_tbtaskchapter: path.join(BASE, "task_tbtaskchapter.json"),
  task_tbtaskprestigegroup: path.join(BASE, "task_tbtaskprestigegroup.json"),
  prestige_tbprestige: path.join(BASE, "prestige_tbprestige.json"),
  prestige_tblevelbreak: path.join(BASE, "prestige_tblevelbreak.json"),
  leida_tbleidatask: path.join(BASE, "leida_tbleidatask.json"),
  leida_tbleidalvl: path.join(BASE, "leida_tbleidalvl.json"),
  gongfa_tbgongfacell: path.join(BASE, "gongfa_tbgongfacell.json"),
  gongfa_tbsection: path.join(BASE, "gongfa_tbsection.json"),
  gongfa_tbsubordinatenode: path.join(BASE, "gongfa_tbsubordinatenode.json"),
  soldier_tbsoldier: path.join(BASE, "soldier_tbsoldier.json"),
  godlottery_tbpool: path.join(BASE, "godlottery_tbpool.json"),
  buildingv2_tbbuildingv2jingjie: path.join(BASE, "buildingv2_tbbuildingv2jingjie.json"),
  common_gift_tbgift: path.join(BASE, "common_gift_tbcommongift.json"),
  buidingv2_tbbuildingv2system: path.join(BASE, "buidingv2_tbbuildingv2system.json"),
  gvg_doufa_stage_reward_tbgvgdoufastagereward: path.join(BASE, "gvg_doufa_stage_reward_tbgvgdoufastagereward.json"),
  gvg_doufa_achievement_tbgvgdoufaachievement: path.join(BASE, "gvg_doufa_achievement_tbgvgdoufaachievement.json"),
  barrier_tbbarrier: path.join(BASE, "barrier_tbbarrier.json"),
  pet_tbpetlevel: path.join(BASE, "pet_tbpetlevel.json"),
  pet_tbpet: path.join(BASE, "pet_tbpet.json"),
  newrolev2_tbrolerealm: path.join(BASE, "newrolev2_tbrolerealm.json"),
  act_battlepass_tbbattlepassreward: path.join(BASE, "act_battlepass_tbbattlepassreward.json"),
  daily_news_tbdailynews: path.join(BASE, "daily_news_tbdailynews.json"),
  climbing_tbclimbingcharpter: path.join(BASE, "climbing_tbclimbingcharpter.json"),
  constant_tbconstant: path.join(BASE, "constant_tbconstant.json"),
  buildingv2_tbbuildingv2levelup: path.join(BASE, "buildingv2_tbbuildingv2levelup.json"),
  buildingv2_tbbuildingv2module: path.join(BASE, "buildingv2_tbbuildingv2module.json"),
  guide_select_tbguideselect: path.join(BASE, "guide_select_tbguideselect.json"),
  unlock_tbsystemunlock: path.join(BASE, "unlock_tbsystemunlock.json"),
  item_tbitems: path.join(BASE, "item_tbitems.json"),
  character_tbfairy: path.join(BASE, "character_tbfairy.json"),
  character_tbfairylevel: path.join(BASE, "character_tbfairylevel.json"),
  character_tbfairyskill: path.join(BASE, "character_tbfairyskill.json"),
  character_tbfairystar: path.join(BASE, "character_tbfairystar.json"),
  disciple_tbdisciple: path.join(BASE, "disciple_tbdisciple.json"),
  disciple_tbdisciplejingjie: path.join(BASE, "disciple_tbdisciplejingjie.json"),
  disciple_tbdiscipleattr: path.join(BASE, "disciple_tbdiscipleattr.json"),
  disciple_tbdiscipleattrpool: path.join(BASE, "disciple_tbdiscipleattrpool.json"),
  localization_Chinese: path.join(BASE, "localization_Chinese.json"),
  zcds_tbmonsterzc: path.join(BASE, "zcds_tbmonsterzc.json")
};
const cache = Object.create(null);

function table(name) {
  const file = Object.prototype.hasOwnProperty.call(FILES, name) ? FILES[name] : null;
  if (!file) throw new Error("config table not allowed: " + name);
  if (!cache[name]) cache[name] = JSON.parse(fs.readFileSync(file, "utf8"));
  return cache[name];
}

// Read any bundled official config table by file name (without .json).
// Used by the feature systems that mirror official tables directly.
function rawTable(name) {
  const safe = String(name || "").replace(/[^A-Za-z0-9_\-]/g, "");
  if (!safe) return [];
  if (!cache[safe]) {
    cache[safe] = JSON.parse(fs.readFileSync(path.join(BASE, safe + ".json"), "utf8"));
  }
  return cache[safe];
}

module.exports.rawTable = rawTable;

let fangshiCache = null;

// FangShi (坊市) shops and their wares, indexed for fast lookup.
function fangshi() {
  if (fangshiCache) return fangshiCache;
  const shops = table("fangshi_tbfangshimain");
  const wares = table("fangshi_tbfangshiwares");
  const shopById = new Map();
  const wareById = new Map();
  const waresByShop = new Map();
  shops.forEach(function (s) {
    shopById.set(s.id, s);
    waresByShop.set(s.id, []);
  });
  wares.forEach(function (w) {
    wareById.set(w.id, w);
    const list = waresByShop.get(w.shop_id);
    if (list) list.push(w);
  });
  fangshiCache = { shops: shops, shopById: shopById, wareById: wareById, waresByShop: waresByShop };
  return fangshiCache;
}

// ---- SLG world map data ----
let slgResCache = null;
let slgMonCache = null;

// Resource nodes available to spawn on the world map (low level first).
function slgResources() {
  if (slgResCache) return slgResCache;
  const rows = table("slg_res_tbslgres").filter(function (r) {
    return r.resType > 0 && r.level >= 1 && r.level <= 6;
  });
  slgResCache = rows;
  return slgResCache;
}

// Monster nodes available to spawn on the world map.
function slgMonsters() {
  if (slgMonCache) return slgMonCache;
  const rows = table("slg_res_tbslgmonster").filter(function (r) {
    return r.level >= 1 && r.level <= 6 && r.monster_id > 0;
  });
  slgMonCache = rows;
  return slgMonCache;
}

// World grid dimensions for a map id (map 2 is the 300x300 world map).
function slgMapSize(mapId) {
  const rows = table("slg_map_tbslgmap");
  const row = rows.find(function (r) { return Number(r.map_id) === Number(mapId); });
  const size = row && Array.isArray(row.size) ? row.size : [300, 300];
  return { width: Number(size[0]) || 300, height: Number(size[1]) || 300 };
}

// Activities that can be shown in the activity hall for this single server.
function activities(limit) {
  // Include every non-deleted activity: panels the client derives from its own
  // config (e.g. 同修仙途 / GodTrial) only get a correct countdown when the
  // server also publishes their info (otherwise it falls back to an expired
  // config window and renders 00:00).
  const rows = table("activity_control_tbactivityopen").filter(function (a) {
    return !a.delete;
  });
  rows.sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
  return limit ? rows.slice(0, limit) : rows;
}

let sevenCache = null;

// Seven-day sign-in rewards grouped by activity id (activity_group).
function sevenRewards(activityId) {
  if (!sevenCache) {
    const rows = table("seven_reward_tbsevenreward");
    const byGroup = new Map();
    rows.forEach(function (r) {
      const key = Number(r.activity_group);
      if (!byGroup.has(key)) byGroup.set(key, []);
      byGroup.get(key).push(r);
    });
    sevenCache = byGroup;
  }
  return (sevenCache.get(Number(activityId)) || []).slice().sort(function (a, b) {
    return Number(a.activity_day) - Number(b.activity_day);
  });
}

let delegationCache = null;

function delegationTask(taskId) {
  if (!delegationCache) {
    const rows = table("gvg_delegation_tbgvgdelegationtask");
    delegationCache = new Map();
    rows.forEach(function (r) { delegationCache.set(Number(r.id), r); });
  }
  return delegationCache.get(Number(taskId)) || null;
}

module.exports = { table: table, rawTable: rawTable, fangshi: fangshi, slgResources: slgResources, slgMonsters: slgMonsters, slgMapSize: slgMapSize, activities: activities, sevenRewards: sevenRewards, delegationTask: delegationTask };

// ---- reward table (reward_tbnewreward) ----
// One reward entry is a flat list of item pairs: [itemId, count, itemId, count, ...].
let rewardCache = null;

function rewardItems(rewardId) {
  if (!rewardCache) {
    const rows = table("reward_tbnewreward");
    rewardCache = new Map();
    rows.forEach(function (r) { rewardCache.set(Number(r.id), r); });
  }
  const row = rewardCache.get(Number(rewardId));
  if (!row) return [];
  return pairsToItems(row.item_id);
}

// ---- mine (矿洞) ----
let mineConstCache = null;
let mineOreCache = null;
let mineSlotCache = null;
let mineMoldCache = null;

function mineConstant() {
  if (!mineConstCache) mineConstCache = table("mine_tbmineconstant")[0] || {};
  return mineConstCache;
}

function mineOres() {
  if (!mineOreCache) mineOreCache = table("mine_tbmineoreconfig");
  return mineOreCache;
}

function mineOre(oreType) {
  return mineOres().find(function (r) { return Number(r.ID) === Number(oreType); }) || null;
}

function mineSlots() {
  if (!mineSlotCache) mineSlotCache = table("mine_tbmineslotconfig");
  return mineSlotCache;
}

function mineSlot(slotType) {
  return mineSlots().find(function (r) { return Number(r.ID) === Number(slotType); }) || null;
}

function mineMolds() {
  if (!mineMoldCache) mineMoldCache = table("mine_tbminemoldconfig");
  return mineMoldCache;
}

function mineMold(moldId) {
  return mineMolds().find(function (r) { return Number(r.ID) === Number(moldId); }) || null;
}

// ---- SLG doufa (arena) config ----
let doufaCache = null;

function doufaArenas() {
  if (!doufaCache) {
    const rows = table("gvg_doufa_tbgvgdoufa");
    doufaCache = rows.map(function (r) { return r; });
  }
  return doufaCache;
}

function doufaArena(cfgId) {
  return doufaArenas().find(function (r) { return Number(r.id) === Number(cfgId); }) || null;
}

module.exports.rewardItems = rewardItems;
module.exports.mineConstant = mineConstant;
module.exports.mineOres = mineOres;
module.exports.mineOre = mineOre;
module.exports.mineSlots = mineSlots;
module.exports.mineSlot = mineSlot;
module.exports.mineMolds = mineMolds;
module.exports.mineMold = mineMold;
module.exports.doufaArenas = doufaArenas;
module.exports.doufaArena = doufaArena;

// ---- guild ----
let guildConstCache = null;
let guildLevelCache = null;
let guildTechNodeCache = null;
let guildTechLevelCache = null;

function guildConstant() {
  if (!guildConstCache) guildConstCache = table("guildconstant_tbguildconstant")[0] || {};
  return guildConstCache;
}

// Guild level table indexed by level id (id 0 is the base row).
function guildLevels() {
  if (!guildLevelCache) {
    guildLevelCache = table("guild_tbguild").slice().sort(function (a, b) { return Number(a.id) - Number(b.id); });
  }
  return guildLevelCache;
}

function guildLevelByExp(exp) {
  const rows = guildLevels();
  let level = 0;
  for (const r of rows) {
    // Row id 0 is the base row; row exp values are ascending except for the
    // final cap row exported with exp=0, which must not be treated as level 1.
    if (Number(r.id) === 0) continue;
    const need = Number(r.exp);
    if (need > 0 && Number(exp) >= need) level = Number(r.id);
  }
  return level;
}

function guildLevelRow(level) {
  const rows = guildLevels();
  return rows.find(function (r) { return Number(r.id) === Number(level); }) || rows[0] || {};
}

function guildTechNodes() {
  if (!guildTechNodeCache) guildTechNodeCache = table("guild_tech_node_tbguildtechnode");
  return guildTechNodeCache;
}

function guildTechNode(nodeId) {
  return guildTechNodes().find(function (r) { return Number(r.id) === Number(nodeId); }) || null;
}

// All level rows for a node, ordered by level.
function guildTechLevels(nodeId) {
  if (!guildTechLevelCache) {
    const byNode = new Map();
    table("guild_tech_level_tbguildtechlevel").forEach(function (r) {
      const key = Number(r.node_id);
      if (!byNode.has(key)) byNode.set(key, []);
      byNode.get(key).push(r);
    });
    byNode.forEach(function (list) {
      list.sort(function (a, b) { return Number(a.level) - Number(b.level); });
    });
    guildTechLevelCache = byNode;
  }
  return guildTechLevelCache.get(Number(nodeId)) || [];
}

function guildTechLevelRow(nodeId, level) {
  return guildTechLevels(nodeId).find(function (r) { return Number(r.level) === Number(level); }) || null;
}

function guildTechTabs() {
  return table("guild_tech_tab_tbguildtechtab");
}

let guildPositionCache = null;

// Guild positions, ordered by rank (1 = president).
function guildPositions() {
  if (!guildPositionCache) {
    guildPositionCache = table("guild_position_tbguildposition").slice().sort(function (a, b) {
      return Number(a.id) - Number(b.id);
    });
  }
  return guildPositionCache;
}

module.exports.guildConstant = guildConstant;
module.exports.guildLevels = guildLevels;
module.exports.guildLevelByExp = guildLevelByExp;
module.exports.guildLevelRow = guildLevelRow;
module.exports.guildTechNodes = guildTechNodes;
module.exports.guildTechNode = guildTechNode;
module.exports.guildTechLevels = guildTechLevels;
module.exports.guildTechLevelRow = guildTechLevelRow;
module.exports.guildTechTabs = guildTechTabs;
module.exports.guildPositions = guildPositions;

// ---- 域外天魔 (GvG alliance boss) ----
let bossActivityCache = null;
let bossRankCache = null;

function bossActivity() {
  if (!bossActivityCache) bossActivityCache = table("gvg_boss_activity")[0] || {};
  return bossActivityCache;
}

// Difficulty rows applicable to this server, lowest hard level first.
function bossDifficulties() {
  const rows = table("gvg_boss_difficulty").filter(function (r) {
    return Number(r.open) === 1;
  });
  rows.sort(function (a, b) { return Number(a.hard) - Number(b.hard); });
  return rows;
}

function bossDifficulty(key) {
  return table("gvg_boss_difficulty").find(function (r) { return Number(r.key) === Number(key); }) || null;
}

// Damage threshold rows (single + alliance) used for reward claiming.
function bossRankRows() {
  if (!bossRankCache) {
    bossRankCache = table("gvg_boss_rank").slice().sort(function (a, b) {
      return Number(a.single_damage && a.single_damage[0]) - Number(b.single_damage && b.single_damage[0]);
    });
  }
  return bossRankCache;
}

function bossDonations() {
  return table("gvg_boss_donation");
}

function guildLingChiLevels() {
  return table("guild_lingchi_level");
}

module.exports.bossActivity = bossActivity;
module.exports.bossDifficulties = bossDifficulties;
module.exports.bossDifficulty = bossDifficulty;
module.exports.bossRankRows = bossRankRows;
module.exports.bossDonations = bossDonations;
module.exports.guildLingChiLevels = guildLingChiLevels;

// ---- tower / general event (for CSCommonEventUpdateBattlePassTimeReq) ----
let towerStageCache = null;
let generalEventCache = null;

function towerStages() {
  if (!towerStageCache) towerStageCache = table("tower_stage");
  return towerStageCache;
}

function towerStage(stageId) {
  return towerStages().find(function (r) { return Number(r.id) === Number(stageId); }) || null;
}

function generalEvents() {
  if (!generalEventCache) {
    try { generalEventCache = table("general_event"); } catch (e) { generalEventCache = []; }
  }
  return generalEventCache;
}

function generalEventById(eventId) {
  return generalEvents().find(function (r) { return Number(r.shijian_id) === Number(eventId); }) || null;
}

function generalEventByStage(stageId) {
  return generalEvents().find(function (r) { return Number(r.battle_stage_id) === Number(stageId); }) || null;
}

module.exports.towerStages = towerStages;
module.exports.towerStage = towerStage;
module.exports.generalEventById = generalEventById;
module.exports.generalEventByStage = generalEventByStage;

// ---- tasks / chapters ----
let taskMapCache = null;
let chapterCache = null;

function taskRow(taskId) {
  if (!taskMapCache) {
    taskMapCache = new Map();
    table("task_tbtask").forEach(function (r) { taskMapCache.set(Number(r.id), r); });
  }
  return taskMapCache.get(Number(taskId)) || null;
}

// A reward column can be either a flat [itemId, count, itemId, count, ...] list
// (gift rewards) or a list of [itemId, count] pairs (task/chapter rewards).
function pairsToItems(list) {
  const out = [];
  if (!Array.isArray(list) || !list.length) return out;
  if (Array.isArray(list[0])) {
    list.forEach(function (p) {
      if (!Array.isArray(p)) return;
      const itemId = Number(p[0]);
      const count = Number(p[1]);
      if (itemId > 0 && count > 0) out.push({ ItemId: itemId, ItemNum: count });
    });
    return out;
  }
  for (let i = 0; i + 1 < list.length; i += 2) {
    const itemId = Number(list[i]);
    const count = Number(list[i + 1]);
    if (itemId > 0 && count > 0) out.push({ ItemId: itemId, ItemNum: count });
  }
  return out;
}

function taskRewards(taskId) {
  const row = taskRow(taskId);
  return row ? pairsToItems(row.reward) : [];
}

function taskChapters() {
  if (!chapterCache) chapterCache = table("task_tbtaskchapter");
  return chapterCache;
}

function taskChapter(chapterId) {
  return taskChapters().find(function (r) { return Number(r.chapter_id) === Number(chapterId); }) || null;
}

module.exports.taskRow = taskRow;
module.exports.taskRewards = taskRewards;
module.exports.taskChapter = taskChapter;
module.exports.taskChapters = taskChapters;
module.exports.pairsToItems = pairsToItems;

// ---- common gift (礼包) ----
let giftMapCache = null;

function giftRow(giftId) {
  if (!giftMapCache) {
    giftMapCache = new Map();
    table("common_gift_tbgift").forEach(function (r) { giftMapCache.set(Number(r.id), r); });
  }
  return giftMapCache.get(Number(giftId)) || null;
}

module.exports.giftRow = giftRow;
module.exports.gift = giftRow;

// ---- buildings (system rows: dizi_num / xianyou_num capacity) ----
let buildingSystemCache = null;

function buildingSystem(buildingId) {
  if (!buildingSystemCache) {
    buildingSystemCache = new Map();
    table("buidingv2_tbbuildingv2system").forEach(function (r) {
      buildingSystemCache.set(Number(r.id), r);
    });
  }
  return buildingSystemCache.get(Number(buildingId)) || null;
}

module.exports.buildingSystem = buildingSystem;

// ---- SLG arena reward tables ----
let doufaStageCache = null;
let doufaAchCache = null;

function doufaStageRewards(group) {
  if (!doufaStageCache) doufaStageCache = table("gvg_doufa_stage_reward_tbgvgdoufastagereward");
  return doufaStageCache.filter(function (r) { return Number(r.group) === Number(group); })
    .sort(function (a, b) { return Number(a.attace_time) - Number(b.attace_time); });
}

function doufaAchievements(group) {
  if (!doufaAchCache) doufaAchCache = table("gvg_doufa_achievement_tbgvgdoufaachievement");
  return doufaAchCache.filter(function (r) { return Number(r.group) === Number(group); })
    .sort(function (a, b) { return Number(a.id) - Number(b.id); });
}

module.exports.doufaStageRewards = doufaStageRewards;
module.exports.doufaAchievements = doufaAchievements;

// ---- barrier (关卡) ----
let barrierMapCache = null;

function barrierRow(id) {
  if (!barrierMapCache) {
    barrierMapCache = new Map();
    table("barrier_tbbarrier").forEach(function (r) { barrierMapCache.set(Number(r.id), r); });
  }
  return barrierMapCache.get(Number(id)) || null;
}

module.exports.barrierRow = barrierRow;

// ---- pet level ----
let petLevelCache = null;
let petRowCache = null;

function petRow(petId) {
  if (!petRowCache) {
    petRowCache = new Map();
    table("pet_tbpet").forEach(function (r) { petRowCache.set(Number(r.id), r); });
  }
  return petRowCache.get(Number(petId)) || null;
}

// Rows are keyed by group_id (pet_tbpet.level_group), not by pet id.
function petLevelRows(groupId) {
  if (!petLevelCache) {
    const byGroup = new Map();
    table("pet_tbpetlevel").forEach(function (r) {
      const k = Number(r.group_id);
      if (!byGroup.has(k)) byGroup.set(k, []);
      byGroup.get(k).push(r);
    });
    byGroup.forEach(function (list) { list.sort(function (a, b) { return Number(a.level) - Number(b.level); }); });
    petLevelCache = byGroup;
  }
  return petLevelCache.get(Number(groupId)) || [];
}

module.exports.petRow = petRow;
module.exports.petLevelRows = petLevelRows;

// ---- 境界上限（newrolev2_tbrolerealm 的 id 范围）----
let roleRealmMaxCache = 0;

function roleRealmMax() {
  if (!roleRealmMaxCache) {
    const rows = table("newrolev2_tbrolerealm");
    roleRealmMaxCache = rows.reduce(function (a, r) { return Math.max(a, Number(r.id) || 0); }, 0) || 33;
  }
  return roleRealmMaxCache;
}

module.exports.roleRealmMax = roleRealmMax;

// ---- battle pass ----
let bpCache = null;

function battlePassRows(group) {
  if (!bpCache) {
    const byGroup = new Map();
    table("act_battlepass_tbbattlepassreward").forEach(function (r) {
      const k = Number(r.group);
      if (!byGroup.has(k)) byGroup.set(k, []);
      byGroup.get(k).push(r);
    });
    byGroup.forEach(function (list) { list.sort(function (a, b) { return Number(a.exp) - Number(b.exp); }); });
    bpCache = byGroup;
  }
  return bpCache.get(Number(group)) || [];
}

module.exports.battlePassRows = battlePassRows;

// ---- 每日要闻（地标小报 daily_news_tbdailynews）----
let dailyNewsCache = null;

function dailyNewsRows() {
  if (!dailyNewsCache) dailyNewsCache = table("daily_news_tbdailynews");
  return dailyNewsCache;
}

function dailyNewsRow(id) {
  return dailyNewsRows().find(function (r) { return Number(r.id) === Number(id); }) || null;
}

module.exports.dailyNewsRows = dailyNewsRows;
module.exports.dailyNewsRow = dailyNewsRow;

// ---- 登天塔（climbing_tbclimbingcharpter）：仙盟同门章节奖励 ----
let climbingChapterCache = null;

function climbingChapters() {
  if (!climbingChapterCache) climbingChapterCache = table("climbing_tbclimbingcharpter");
  return climbingChapterCache;
}

function climbingChapter(id) {
  return climbingChapters().find(function (r) { return Number(r.id) === Number(id); }) || null;
}

module.exports.climbingChapters = climbingChapters;
module.exports.climbingChapter = climbingChapter;

// ---- constant_tbconstant ----
let constantRowCache = null;

function constant() {
  if (!constantRowCache) {
    const raw = table("constant_tbconstant");
    constantRowCache = Array.isArray(raw) ? (raw[0] || {}) : (raw || {});
  }
  return constantRowCache;
}

function initialBuildings() {
  const c = constant();
  if (Array.isArray(c.initial_buildings) && c.initial_buildings.length) {
    return c.initial_buildings.map(function (p) { return Number(Array.isArray(p) ? p[0] : p); }).filter(function (id) { return id > 0; });
  }
  return [1001, 2001, 75001];
}

module.exports.constant = constant;
module.exports.initialBuildings = initialBuildings;

// ---- buildingv2_tbbuildingv2levelup (keyed by lvl = type * 100 + curLv) ----
let buildingLevelUpCache = null;

function buildingLevelUp(buildingType, curLv) {
  if (!buildingLevelUpCache) {
    buildingLevelUpCache = new Map();
    table("buildingv2_tbbuildingv2levelup").forEach(function (r) {
      buildingLevelUpCache.set(Number(r.lvl), r);
    });
  }
  return buildingLevelUpCache.get(Number(buildingType) * 100 + Number(curLv)) || null;
}

module.exports.buildingLevelUp = buildingLevelUp;

// ---- buildingv2_tbbuildingv2module (keyed by type:curLv) ----
let buildingModuleCache = null;

function buildingModule(moduleType, curLv) {
  if (!buildingModuleCache) {
    buildingModuleCache = new Map();
    table("buildingv2_tbbuildingv2module").forEach(function (r) {
      buildingModuleCache.set(Number(r.type) + ":" + Number(r.lvl), r);
    });
  }
  return buildingModuleCache.get(Number(moduleType) + ":" + Number(curLv)) || null;
}

module.exports.buildingModule = buildingModule;

// ---- guide_select_tbguideselect ----
let guideSelectCache = null;

function guideSelect(id) {
  if (!guideSelectCache) {
    guideSelectCache = new Map();
    table("guide_select_tbguideselect").forEach(function (r) {
      guideSelectCache.set(Number(r.id), r);
    });
  }
  return guideSelectCache.get(Number(id)) || null;
}

module.exports.guideSelect = guideSelect;

// ---- unlock_tbsystemunlock ----
let systemUnlockCache = null;

function systemUnlock(unlockId) {
  if (!systemUnlockCache) {
    systemUnlockCache = new Map();
    table("unlock_tbsystemunlock").forEach(function (r) {
      systemUnlockCache.set(Number(r.unlock_id), r);
    });
  }
  return systemUnlockCache.get(Number(unlockId)) || null;
}

module.exports.systemUnlock = systemUnlock;
module.exports.generalEvents = generalEvents;
