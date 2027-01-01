"use strict";
/*
 * 建造队列解锁与特权卡联动。
 *
 * 客户端 BuildingQueuePop / BuildingQueue 判断队列是否解锁完全依赖玩家属性
 * EAttr.building_queue (1002)：该属性来自服务端登录时的 SCPropInfo 与运行期的
 * SCPropUpdate。官方配置里：
 *   - 第二建造队列礼包 common_gift 100904 -> 永久特权卡 privilege 101，特权属性 [[1002, 1]]
 *   - 第三建造队列礼包 common_gift 100905 -> 永久特权卡 privilege 104，特权属性 [[1002, 1]]
 *   - 礼包奖励里的道具 27 / 48 / 49 (func_type=24 特权道具，描述“获得后立即激活”)
 *   - 道具 95 / 96 (auto_type=9 特权道具，auto_id [[特权卡ID, 天数]]，-1=永久)
 *
 * 本模块负责：
 *   1. 获得礼包/道具时激活对应特权卡；
 *   2. 登录/加载旧存档时从限购记录与背包道具自愈补齐特权卡；
 *   3. 由生效中的特权卡计算 building_queue 属性（基础 1 + 各队列特权卡加成，上限取 constant.max_rank）。
 */

const QUEUE_ATTR_ID = 1002;
const BASE_QUEUE_COUNT = 1;
const PERMANENT_EXPIRY_MS = Date.UTC(2099, 11, 31, 23, 59, 59);

let cache = null;

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (fallback || 0);
}

function attrPairs(list) {
  if (!Array.isArray(list) || !list.length) return [];
  if (Array.isArray(list[0])) return list.filter(function (p) { return Array.isArray(p) && p.length >= 2; });
  const out = [];
  for (let i = 0; i + 1 < list.length; i += 2) out.push([list[i], list[i + 1]]);
  return out;
}

function giftRow(config, giftId) {
  const id = num(giftId);
  if (!(id > 0)) return null;
  try {
    if (config && typeof config.gift === "function") {
      const g = config.gift(id);
      if (g) return g;
    }
  } catch (e) {}
  const rows = config && typeof config.rawTable === "function" ? (config.rawTable("common_gift_tbcommongift") || []) : [];
  return rows.find(function (r) { return r && num(r.id) === id; }) || null;
}

function constantRow(config) {
  try {
    if (config && typeof config.constant === "function") return config.constant() || {};
  } catch (e) {}
  try {
    const rows = config && typeof config.table === "function" ? config.table("constant_tbconstant") : null;
    return Array.isArray(rows) ? (rows[0] || {}) : (rows || {});
  } catch (e) {}
  return {};
}

function ensureCache(config) {
  if (cache) return cache;
  const privRows = (config && typeof config.rawTable === "function" ? config.rawTable("common_gift_tbprivilegecard") : []) || [];
  const itemRows = (config && typeof config.rawTable === "function" ? config.rawTable("item_tbitems") : []) || [];
  const gifts = (config && typeof config.rawTable === "function" ? config.rawTable("common_gift_tbcommongift") : []) || [];

  const cardById = new Map();
  const cardByGift = new Map();
  const queueCards = [];
  const queueValueByCard = new Map();

  privRows.forEach(function (row) {
    if (!row) return;
    const id = num(row.id);
    if (!(id > 0)) return;
    cardById.set(id, row);
    const gid = num(row.common_gift_id);
    if (gid > 0) cardByGift.set(String(gid), row);
    let qv = 0;
    attrPairs(row.privilege_attrs).forEach(function (p) {
      if (num(p[0]) === QUEUE_ATTR_ID) qv += num(p[1]);
    });
    if (qv > 0) {
      queueCards.push(row);
      queueValueByCard.set(id, qv);
    }
  });

  // giftId（含同 buy_type_param 的渠道变体礼包，如 100904 / 200100904） -> 特权卡
  const giftToCard = new Map();
  const buyParamToCard = new Map();
  queueCards.forEach(function (row) {
    const cid = num(row.id);
    const gid = num(row.common_gift_id);
    if (!(gid > 0)) return;
    giftToCard.set(String(gid), cid);
    const gift = giftRow(config, gid);
    if (gift && gift.buy_type_param) buyParamToCard.set(String(gift.buy_type_param), cid);
  });
  if (buyParamToCard.size) {
    gifts.forEach(function (g) {
      if (!g) return;
      const cid = buyParamToCard.get(String(g.buy_type_param || ""));
      if (cid) giftToCard.set(String(g.id), cid);
    });
  }

  // 道具 -> 特权卡：礼包奖励里的队列特权道具（27/48/49 等，func_type=24）
  // + auto_type=9 道具（95/96）。注意礼包奖励里还有灵玉/材料等普通道具，
  // 不能把整份奖励列表都映射到特权卡。
  const itemById = new Map();
  itemRows.forEach(function (r) {
    if (r && num(r.id) > 0) itemById.set(num(r.id), r);
  });
  const itemToCard = new Map();
  queueCards.forEach(function (row) {
    const cid = num(row.id);
    const gid = num(row.common_gift_id);
    const gift = giftRow(config, gid);
    if (!gift) return;
    const rewards = Array.isArray(gift.rewards) ? gift.rewards : [];
    rewards.forEach(function (p) {
      const iid = Array.isArray(p) ? num(p[0]) : 0;
      if (!(iid > 0) || itemToCard.has(iid)) return;
      const it = itemById.get(iid);
      if (!it) return;
      const ft = num(it.func_type);
      const at = num(it.auto_type);
      if (ft !== 24 && at !== 9) return;
      itemToCard.set(iid, { cardId: cid, days: num(row.effective_days, -1) });
    });
  });
  itemRows.forEach(function (row) {
    if (!row || num(row.auto_type) !== 9) return;
    const iid = num(row.id);
    if (!(iid > 0)) return;
    attrPairs(row.auto_id).forEach(function (p) {
      const cid = num(p[0]);
      const days = num(p[1]);
      if (cardById.has(cid)) {
        const card = cardById.get(cid);
        itemToCard.set(iid, { cardId: cid, days: days !== 0 ? days : num(card.effective_days, -1) });
      }
    });
  });

  let maxQueue = 0;
  const cRow = constantRow(config);
  const maxRank = cRow && cRow.max_rank;
  if (Array.isArray(maxRank)) {
    maxRank.forEach(function (p) {
      if (Array.isArray(p) && num(p[0]) === QUEUE_ATTR_ID && num(p[1]) > 0) maxQueue = num(p[1]);
    });
  }

  cache = {
    cardById: cardById,
    cardByGift: cardByGift,
    queueCards: queueCards,
    queueValueByCard: queueValueByCard,
    giftToCard: giftToCard,
    itemToCard: itemToCard,
    maxQueue: maxQueue,
    permanentExpiryMs: PERMANENT_EXPIRY_MS
  };
  return cache;
}

function ensurePrivilegeState(s) {
  if (!s.privilege || typeof s.privilege !== "object") s.privilege = {};
  if (!s.privilege.cards || typeof s.privilege.cards !== "object") s.privilege.cards = {};
  return s.privilege;
}

// 内部统一按毫秒存过期时间；兼容极少数按秒落盘的旧值。
function expiryMs(rec) {
  const v = num(rec && rec.privilegeExpiredTime);
  if (v > 0 && v < 1e11) return v * 1000;
  return v;
}

function freeTryMs(rec) {
  const v = num(rec && rec.freeTryExpiredTime);
  if (v > 0 && v < 1e11) return v * 1000;
  return v;
}

function isPaidActive(rec, now) {
  if (!rec || typeof rec !== "object") return false;
  if (rec.permanent === true) return true;
  return expiryMs(rec) > (now || Date.now());
}

function isAnyActive(rec, now) {
  if (isPaidActive(rec, now)) return true;
  return freeTryMs(rec) > (now || Date.now());
}

function activatePrivilegeCard(s, cardId, opts, config, now) {
  const c = ensureCache(config);
  const cid = num(cardId);
  const row = c.cardById.get(cid);
  if (!row) return { changed: false, cardId: cid };
  const st = ensurePrivilegeState(s);
  const key = String(cid);
  let rec = st.cards[key];
  let changed = false;
  if (!rec || typeof rec !== "object") {
    rec = {
      privilegeId: cid,
      prodId: String(row.common_gift_id || ""),
      freeTryExpiredTime: 0,
      privilegeExpiredTime: 0,
      lastRewardDay: "",
      freeTryUsed: false
    };
    st.cards[key] = rec;
    changed = true;
  }
  if (num(rec.privilegeId) !== cid) { rec.privilegeId = cid; changed = true; }
  if (!rec.prodId && row.common_gift_id) { rec.prodId = String(row.common_gift_id); changed = true; }

  const o = opts || {};
  let days = o.days !== undefined ? num(o.days) : num(row.effective_days, -1);
  if (o.permanent) days = -1;
  const ts = now || Date.now();
  let targetMs;
  if (days <= 0) {
    targetMs = c.permanentExpiryMs;
    if (rec.permanent !== true) { rec.permanent = true; changed = true; }
    rec.queueExpiryNotified = true;
  } else {
    targetMs = ts + days * 86400 * 1000;
    if (rec.permanent === true) return { changed: changed, cardId: cid, row: row };
    rec.queueExpiryNotified = false;
  }
  if (expiryMs(rec) < targetMs) {
    rec.privilegeExpiredTime = targetMs;
    changed = true;
  }
  return { changed: changed, cardId: cid, row: row };
}

function activateGiftPrivilege(s, gift, times, config, now) {
  if (!gift) return { changed: false, cardId: 0 };
  const c = ensureCache(config);
  const cid = c.giftToCard.get(String(gift.id));
  if (!cid) return { changed: false, cardId: 0 };
  const row = c.cardById.get(cid);
  const baseDays = num(row && row.effective_days, -1);
  const n = Math.max(1, num(times, 1));
  const days = baseDays > 0 ? baseDays * n : baseDays;
  return activatePrivilegeCard(s, cid, { days: days }, config, now);
}

function activateFromItem(s, itemId, count, config, now) {
  const c = ensureCache(config);
  const m = c.itemToCard.get(num(itemId));
  if (!m) return { changed: false, cardId: 0 };
  const n = Math.max(1, num(count, 1));
  const days = m.days > 0 ? m.days * n : m.days;
  return activatePrivilegeCard(s, m.cardId, { days: days }, config, now);
}

// 登录/加载旧存档时自愈：已购礼包 100904/100905 或背包中仍有队列特权道具，
// 但 s.privilege.cards 尚未记录对应特权卡的，补齐为已解锁状态。
function selfHealQueuePrivileges(s, config, now) {
  if (!s) return false;
  const c = ensureCache(config);
  const ts = now || Date.now();
  let changed = false;
  ensurePrivilegeState(s);

  const r = s.recharge && typeof s.recharge === "object" ? s.recharge : null;
  const history = (r && r.history && typeof r.history === "object") ? r.history : {};
  Object.keys(history).forEach(function (gid) {
    if (!(num(history[gid]) > 0)) return;
    const cid = c.giftToCard.get(String(gid));
    if (!cid) return;
    const row = c.cardById.get(cid);
    const res = activatePrivilegeCard(s, cid, { days: num(row && row.effective_days, -1) }, config, ts);
    if (res.changed) changed = true;
  });

  const items = s.items && typeof s.items === "object" ? s.items : {};
  Object.keys(items).forEach(function (k) {
    if (!(num(items[k]) > 0)) return;
    const m = c.itemToCard.get(num(k));
    if (!m) return;
    const res = activatePrivilegeCard(s, m.cardId, { days: m.days }, config, ts);
    if (res.changed) changed = true;
  });

  return changed;
}

// 队列相关状态的轻量快照：count 为生效队列上限，sig 区分每张队列特权卡当前是
// 付费永久(P)还是免费试用(T)。用于在赠礼/道具流程中识别“数值没变但状态从试用
// 变为已购买”或 addItem 已提前激活特权卡导致 activate*().changed 被吞掉的情况。
function queueStateSnapshot(s, config, now) {
  const ts = now || Date.now();
  const c = ensureCache(config);
  const cards = (s && s.privilege && s.privilege.cards && typeof s.privilege.cards === "object") ? s.privilege.cards : {};
  const parts = [];
  c.queueValueByCard.forEach(function (val, cid) {
    let rec = null;
    Object.keys(cards).forEach(function (k) {
      const r = cards[k];
      if (!r || typeof r !== "object" || rec) return;
      const id = num(r.privilegeId !== undefined && r.privilegeId !== null ? r.privilegeId : k);
      if (id === cid) rec = r;
    });
    const paid = isPaidActive(rec, ts);
    const trial = !paid && isAnyActive(rec, ts);
    if (paid || trial) parts.push(cid + ":" + (paid ? "P" : "T"));
  });
  parts.sort();
  return {
    count: buildingQueueCount(s, config, ts),
    sig: parts.join(",")
  };
}

// 在线期间免费试用/限时队列特权卡到期：每个到期周期仅标记一次，供 tick 推送
// SCPropUpdate 把 building_queue 从 2/3 降回真实值，避免客户端停留在试用期数值。
function markQueueExpiries(s, config, now) {
  const ts = now || Date.now();
  const c = ensureCache(config);
  const cards = (s && s.privilege && s.privilege.cards && typeof s.privilege.cards === "object") ? s.privilege.cards : null;
  if (!cards) return { changed: false, expired: [] };
  let changed = false;
  const expired = [];
  Object.keys(cards).forEach(function (k) {
    const rec = cards[k];
    if (!rec || typeof rec !== "object") return;
    const cid = num(rec.privilegeId !== undefined && rec.privilegeId !== null ? rec.privilegeId : k);
    if (!(c.queueValueByCard.get(cid) > 0)) return;
    if (isAnyActive(rec, ts)) return;
    if (!(freeTryMs(rec) > 0 || expiryMs(rec) > 0)) return;
    if (rec.queueExpiryNotified !== true) {
      rec.queueExpiryNotified = true;
      changed = true;
      expired.push(cid);
    }
  });
  return { changed: changed, expired: expired };
}

// 生效的队列上限：基础 1 + 各已激活队列特权卡加成，封顶 constant.max_rank[1002]。
// 不依赖必须先执行 selfHeal：同时参考特权卡记录、礼包购买记录与背包道具，保证
// 登录下发与购买后推送始终一致。
function buildingQueueCount(s, config, now) {
  if (!s) return BASE_QUEUE_COUNT;
  const c = ensureCache(config);
  const ts = now || Date.now();
  const active = new Set();

  const cards = (s.privilege && s.privilege.cards && typeof s.privilege.cards === "object") ? s.privilege.cards : {};
  Object.keys(cards).forEach(function (k) {
    const rec = cards[k];
    if (!isAnyActive(rec, ts)) return;
    const cid = num(rec.privilegeId !== undefined && rec.privilegeId !== null ? rec.privilegeId : k);
    if (c.queueValueByCard.get(cid) > 0) active.add(cid);
  });

  const r = s.recharge && typeof s.recharge === "object" ? s.recharge : null;
  const history = (r && r.history && typeof r.history === "object") ? r.history : {};
  Object.keys(history).forEach(function (gid) {
    if (!(num(history[gid]) > 0)) return;
    const cid = c.giftToCard.get(String(gid));
    if (cid) active.add(cid);
  });

  const items = s.items && typeof s.items === "object" ? s.items : {};
  Object.keys(items).forEach(function (k) {
    if (!(num(items[k]) > 0)) return;
    const m = c.itemToCard.get(num(k));
    if (m) active.add(m.cardId);
  });

  let total = BASE_QUEUE_COUNT;
  active.forEach(function (cid) { total += num(c.queueValueByCard.get(cid)); });
  if (c.maxQueue > 0) total = Math.min(total, c.maxQueue);
  return Math.max(1, total);
}

function queueCards(config) {
  return ensureCache(config).queueCards.slice();
}

function isQueuePrivilegeCard(cardId, config) {
  return ensureCache(config).queueValueByCard.get(num(cardId)) > 0;
}

function resetCache() {
  cache = null;
}

module.exports = {
  QUEUE_ATTR_ID: QUEUE_ATTR_ID,
  BASE_QUEUE_COUNT: BASE_QUEUE_COUNT,
  PERMANENT_EXPIRY_MS: PERMANENT_EXPIRY_MS,
  expiryMs: expiryMs,
  freeTryMs: freeTryMs,
  isPaidActive: isPaidActive,
  isAnyActive: isAnyActive,
  ensurePrivilegeState: ensurePrivilegeState,
  activatePrivilegeCard: activatePrivilegeCard,
  activateGiftPrivilege: activateGiftPrivilege,
  activateFromItem: activateFromItem,
  selfHealQueuePrivileges: selfHealQueuePrivileges,
  buildingQueueCount: buildingQueueCount,
  queueStateSnapshot: queueStateSnapshot,
  markQueueExpiries: markQueueExpiries,
  queueCards: queueCards,
  isQueuePrivilegeCard: isQueuePrivilegeCard,
  resetCache: resetCache
};
