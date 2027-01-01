"use strict";
/*
 * 订阅 / 问卷 / 特权卡 / 每日 VIP 礼包：
 * CSSubscribe*、CSFeedSubscribe*、CSGetSurveyRewardReq、
 * CSPrivilegeCardFreeTry、CSReceivePrivilegeCardRewardReq、CSGetDailyVipReward。
 */

const buildQueue = require("./build_queue");
const vip = require("./vip_common");

module.exports = function createCardHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function constantRow() {
    const rows = C.table("constant_tbconstant");
    return rows[0] || {};
  }

  function propUpdateFrame(s, fallbackQueue) {
    let props = null;
    if (api && typeof api.rolePropsObj === "function") {
      try { props = api.rolePropsObj(s); } catch (e) { props = null; }
    }
    if (!props) props = { 1002: fallbackQueue };
    return C.build("SCPropUpdate", { Props: props });
  }

  function pushRows() {
    return C.table("business_tbpush");
  }

  function subscribeState(s) {
    if (!s.subscribe || typeof s.subscribe !== "object") s.subscribe = {};
    const st = s.subscribe;
    if (!st.subscribes || typeof st.subscribes !== "object") st.subscribes = {};
    if (!st.used || typeof st.used !== "object") st.used = {};
    if (!Array.isArray(st.rewardRecord)) st.rewardRecord = [];
    if (!Array.isArray(st.feedPushIds)) st.feedPushIds = [];
    return st;
  }

  function subscribeInfoObj(st, userId) {
    const rows = pushRows();
    const subscribes = {};
    const left = {};
    rows.forEach(function (row) {
      const pushId = num(row.pushId || row.id);
      const open = String(row.is_open) !== "false";
      const stored = st.subscribes[String(pushId)];
      subscribes[pushId] = stored === undefined ? open : !!stored;
      const maxTimes = Math.max(0, num(row.max_times, 0));
      const used = num(st.used[String(pushId)]);
      const remain = maxTimes > 0 ? Math.max(0, maxTimes - used) : 0;
      left[String(pushId)] = remain;
      if (row.TemplateId) left[String(row.TemplateId)] = remain;
    });
    return {
      UserId: num(userId),
      Subscribes: subscribes,
      LeftSubscribeCnt: left,
      RewardRecord: st.rewardRecord.slice()
    };
  }

  function pushTemplateFor(pushId) {
    const rows = pushRows();
    const hit = rows.find(function (r) { return num(r.pushId || r.id) === num(pushId); }) || rows[0] || null;
    return hit ? (hit.TemplateId || String(hit.pushId || hit.id)) : "";
  }

  // ---------- 特权卡 ----------
  function privilegeRows() {
    return C.table("common_gift_tbprivilegecard");
  }

  function privilegeRowByProdId(prodId) {
    const key = String(prodId === undefined || prodId === null ? "" : prodId);
    if (!key) return null;
    const rows = privilegeRows();
    return rows.find(function (r) { return String(r.common_gift_id) === key; }) ||
      rows.find(function (r) { return String(r.id) === key; }) || null;
  }

  function privilegeState(s) {
    if (!s.privilege || typeof s.privilege !== "object") s.privilege = {};
    const st = s.privilege;
    if (!st.cards || typeof st.cards !== "object") st.cards = {};
    return st;
  }

  // 协议与客户端（PrivilegeCardData）统一用“秒级时间戳”，存档内部用毫秒。
  function secOf(ms) {
    const v = num(ms);
    return v > 0 ? Math.floor(v / 1000) : 0;
  }

  function cardObj(privId, rec, now) {
    const today = C.todayKey(now);
    const paid = buildQueue.isPaidActive(rec, now);
    const trial = !paid && buildQueue.freeTryMs(rec) > now;
    const expSec = secOf(buildQueue.expiryMs(rec));
    const freeTrySec = secOf(buildQueue.freeTryMs(rec));
    return {
      PrivilegeId: num(rec.privilegeId !== undefined ? rec.privilegeId : privId),
      // pb.PrivilegeCardState: Lock=0, HavenTryLock=1, FreeTry=2, Unlock=3。
      // 已购买/永久激活的特权卡必须返回 Unlock(3)，客户端 PrivilegeCardData.IsBuyVip /
      // CheckPrivilegeActivated 才会把建造队列礼包识别为已拥有；试用中的卡返回
      // FreeTry(2)，客户端 IsTryVip / TryVipTime / CheckPrivilegeActivated 才生效。
      State: paid ? 3 : (trial ? 2 : 0),
      FreeTryExpiredTime: freeTrySec,
      PrivilegeExpiredTime: expSec,
      RewardState: rec.lastRewardDay === today ? 1 : 0
    };
  }

  function privilegeNotifyObj(s, primaryProdId) {
    const st = privilegeState(s);
    const now = Date.now();
    const cards = [];
    let primary = null;
    Object.keys(st.cards).forEach(function (k) {
      const rec = st.cards[k];
      if (!rec || typeof rec !== "object") return;
      cards.push(cardObj(k, rec, now));
      if (primaryProdId && String(rec.prodId) === String(primaryProdId)) primary = rec;
      if (!primary && !primaryProdId) primary = rec;
    });
    if (!primary && primaryProdId) {
      // Even without a stored record, return a zeroed card entry for the requested prod.
      const row = privilegeRowByProdId(primaryProdId);
      if (row) cards.push(cardObj(row.id, { privilegeId: row.id, prodId: String(primaryProdId) }, now));
    }
    const p = primary || null;
    const pPaid = p && buildQueue.isPaidActive(p, now);
    const pTrial = p && !pPaid && buildQueue.freeTryMs(p) > now;
    const pExpSec = p ? secOf(buildQueue.expiryMs(p)) : 0;
    const pFreeTrySec = p ? secOf(buildQueue.freeTryMs(p)) : 0;
    return {
      State: pPaid ? 3 : (pTrial ? 2 : 0),
      FreeTryExpiredTime: pFreeTrySec,
      PrivilegeExpiredTime: pExpSec,
      RewardState: p && p.lastRewardDay === C.todayKey(now) ? 1 : 0,
      Cards: cards
    };
  }

  // ---------- 每日 VIP ----------
  function vipLevelInfo(s) {
    // 客户端 PlayerData.VipExp 以道具 40（vip_exp）数量为准；vip_common 与
    // VipData.CalculateVipLevel 规则保持一致（仅按道具 40 计算，含顶档 exp=0 行）。
    return vip.vipLevelInfo(s);
  }

  return {
    handlers: {
      CSGetSubscribeInfoReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const targetId = num(body && body.RoleId) || selfId;
        let targetSt = s;
        if (targetId !== selfId) {
          const entry = C.findRoleEntry(targetId);
          if (entry && entry.state) targetSt = entry.state;
        }
        const st = subscribeState(targetSt);
        const userId = num(targetSt.player && targetSt.player.userId) || num(targetSt.player && targetSt.player.roleId) || targetId;
        return [C.build("SCSubscribeInfoResp", subscribeInfoObj(st, userId))];
      },

      CSSubscribeReq: function (ctx, body) {
        const s = store.get();
        const st = subscribeState(s);
        const pushId = num(body && body.PushId);
        const openIds = Array.isArray(body && body.OpenIds) ? body.OpenIds.map(Number) : [];
        const isForever = !!(body && body.IsForever);
        if (pushId > 0) st.subscribes[String(pushId)] = true;
        openIds.forEach(function (id) {
          if (id > 0) st.subscribes[String(id)] = true;
        });
        const templateId = pushTemplateFor(pushId);
        const items = [];
        if ((isForever || openIds.length > 0 || pushId > 0) && templateId && st.rewardRecord.indexOf(templateId) < 0) {
          const award = constantRow().wx_subscribe_award;
          const granted = C.grantItems(s, award);
          if (granted.length) {
            granted.forEach(function (it) { items.push(it); });
            st.rewardRecord.push(templateId);
          }
        }
        C.save(s);
        const out = [C.build("SCSubscribeInfoResp", subscribeInfoObj(st, num(s.player && s.player.userId) || C.roleIdOf(s)))];
        if (items.length) C.pushItems(s, out);
        return out;
      },

      CSOpSubscribeSettingReq: function (ctx, body) {
        const s = store.get();
        const st = subscribeState(s);
        const openIds = Array.isArray(body && body.OpenIds) ? body.OpenIds.map(Number) : [];
        const closeIds = Array.isArray(body && body.CloseIds) ? body.CloseIds.map(Number) : [];
        openIds.forEach(function (id) { if (id > 0) st.subscribes[String(id)] = true; });
        closeIds.forEach(function (id) { if (id > 0) st.subscribes[String(id)] = false; });
        C.save(s);
        return [C.build("SCSubscribeInfoResp", subscribeInfoObj(st, num(s.player && s.player.userId) || C.roleIdOf(s)))];
      },

      CSFeedSubscribeInfoReq: function (ctx, body) {
        const s = store.get();
        const st = subscribeState(s);
        return [C.build("SCFeedSubscribeInfoResp", { PushIds: st.feedPushIds.map(Number) })];
      },

      CSFeedSubscribeReq: function (ctx, body) {
        const s = store.get();
        const st = subscribeState(s);
        const ids = Array.isArray(body && body.PushIds) ? body.PushIds.map(Number) : [];
        ids.forEach(function (id) {
          if (id > 0 && st.feedPushIds.indexOf(id) < 0) st.feedPushIds.push(id);
        });
        C.save(s);
        return [C.build("SCFeedSubscribeResp", { PushIds: st.feedPushIds.map(Number) })];
      },

      CSGetSurveyRewardReq: function (ctx, body) {
        const s = store.get();
        const surveyId = num(body && body.Id);
        const row = C.table("business_tbsurvey").find(function (r) { return num(r && r.id) === surveyId; }) || null;
        if (!row) return [C.build("SCGetSurveyRewardResp", { errCode: 1 })];
        const nowSec = Math.floor(Date.now() / 1000);
        if (nowSec < num(row.start_time) || nowSec > num(row.end_time)) {
          return [C.build("SCGetSurveyRewardResp", { errCode: 1 })];
        }
        if (!s.survey || typeof s.survey !== "object") s.survey = {};
        if (!s.survey.rewarded || typeof s.survey.rewarded !== "object") s.survey.rewarded = {};
        if (s.survey.rewarded[String(surveyId)]) {
          return [C.build("SCGetSurveyRewardResp", { errCode: 1 })];
        }
        const items = C.grantItems(s, row.reward);
        if (!items.length) return [C.build("SCGetSurveyRewardResp", { errCode: 1 })];
        s.survey.rewarded[String(surveyId)] = nowSec;
        C.save(s);
        const out = [C.build("SCGetSurveyRewardResp", { errCode: 0 })];
        C.pushItems(s, out);
        return out;
      },

      CSPrivilegeCardFreeTry: function (ctx, body) {
        const s = store.get();
        const prodId = String((body && body.ProdId) || "");
        const row = privilegeRowByProdId(prodId);
        if (!row) {
          return [C.build("SCPrivilegeCardInfoNotify", privilegeNotifyObj(s, prodId))];
        }
        const st = privilegeState(s);
        const key = String(row.id);
        let rec = st.cards[key];
        const now = Date.now();
        const beforeSnap = buildQueue.queueStateSnapshot(s, C.config, now);
        if (!rec || typeof rec !== "object") {
          rec = {
            privilegeId: num(row.id),
            prodId: prodId || String(row.common_gift_id || row.id),
            freeTryExpiredTime: 0,
            privilegeExpiredTime: 0,
            lastRewardDay: "",
            freeTryUsed: false
          };
          st.cards[key] = rec;
        }
        const active = buildQueue.isAnyActive(rec, now);
        if (!active && !rec.freeTryUsed) {
          rec.freeTryUsed = true;
          rec.freeTryExpiredTime = now + 24 * 3600 * 1000;
          rec.queueExpiryNotified = false;
        }
        if (!rec.prodId) rec.prodId = prodId || String(row.common_gift_id || row.id);
        C.save(s);
        const out = [C.build("SCPrivilegeCardInfoNotify", privilegeNotifyObj(s, rec.prodId))];
        const afterSnap = buildQueue.queueStateSnapshot(s, C.config, now);
        if (afterSnap.count !== beforeSnap.count || afterSnap.sig !== beforeSnap.sig) {
          out.push(propUpdateFrame(s, afterSnap.count));
        }
        return out;
      },

      CSReceivePrivilegeCardRewardReq: function (ctx, body) {
        const s = store.get();
        const st = privilegeState(s);
        const requested = [];
        if (body && body.ProdId) requested.push(String(body.ProdId));
        if (Array.isArray(body && body.ProdIds)) {
          body.ProdIds.forEach(function (p) {
            const key = String(p || "");
            if (key && requested.indexOf(key) < 0) requested.push(key);
          });
        }
        if (!requested.length) {
          Object.keys(st.cards).forEach(function (k) {
            const rec = st.cards[k];
            if (rec && rec.prodId) requested.push(String(rec.prodId));
          });
        }
        const now = Date.now();
        const today = C.todayKey(now);
        const allItems = [];
        const successProdIds = [];
        requested.forEach(function (prodId) {
          const row = privilegeRowByProdId(prodId);
          if (!row) return;
          const rec = st.cards[String(row.id)];
          if (!rec) return;
          const active = buildQueue.isAnyActive(rec, now);
          if (!active) return;
          if (rec.lastRewardDay === today) return;
          const granted = C.grantItems(s, row.daily_rewards);
          if (!granted.length) return;
          rec.lastRewardDay = today;
          granted.forEach(function (it) { allItems.push(it); });
          successProdIds.push(prodId);
        });
        if (allItems.length) C.save(s);
        const out = [C.build("SCReceivePrivilegeCardRewardResp", {
          ProdId: requested[0] || "",
          Items: allItems,
          ProdIds: successProdIds
        })];
        if (allItems.length) C.pushItems(s, out);
        return out;
      },

      CSGetDailyVipReward: function (ctx, body) {
        const s = store.get();
        const nowMs = Date.now();
        const nowSec = Math.floor(nowMs / 1000);
        const fail = function () { return [C.build("SCGetDailyVipReward", { Items: [] })]; };
        // 客户端 VipDailyGiftItem 仅在 VIP 特权激活时可领取日礼包。
        const endSec = vip.vipEndTimeSec(s);
        if (!(endSec === -1 || endSec > nowSec)) return fail();
        const info = vipLevelInfo(s);
        if (!info.level || !info.row) return fail();
        const v = vip.ensureVip(s);
        const today = C.todayKey(nowMs);
        if (v.dailyRewardDay === today) return fail();
        const giftId = num(info.row.daily_gift);
        const gift = giftId > 0 ? C.rowByField("common_gift_tbcommongift", "id", giftId) : null;
        if (!gift) return fail();
        const items = C.grantItems(s, gift.rewards);
        if (!items.length) return fail();
        v.dailyRewardDay = today;
        v.dailyRewardVipLv = info.level;
        // 客户端按 RechargeData.DailyRechargeCounter.has(giftId) 判断日礼包已领，
        // 该计数只由 SCRechargeCounter.Daily 填充。
        const rec = typeof api.rechargeState === "function"
          ? api.rechargeState(s, nowMs)
          : (s.recharge || (s.recharge = {}));
        if (!rec.daily || typeof rec.daily !== "object") rec.daily = {};
        const giftKey = String(giftId);
        rec.daily[giftKey] = Math.max(1, num(rec.daily[giftKey]));
        C.save(s);
        const out = [C.build("SCGetDailyVipReward", { Items: items })];
        C.pushItems(s, out);
        if (typeof api.rechargeCounterObj === "function") {
          out.push(C.build("SCRechargeCounter", api.rechargeCounterObj(s)));
        }
        return out;
      },

      // 每日免费仙尊点数（连续登录天数递增，按 constant 表 200 + 10*(t-1)、封顶 500 发放道具 40）
      CSGetDailyFreeVipExp: function (ctx, body) {
        const s = store.get();
        const v = vip.ensureVip(s);
        const now = Date.now();
        const today = vip.todayKey(now);
        const fail = function () { return [C.build("SCGetDailyFreeVipExp", { Items: [] })]; };
        if (v.freeExpDay === today) return fail();
        const yesterday = vip.yesterdayKey(now);
        const consecutive = v.signDayKey === yesterday ? Math.max(0, num(v.signCount)) + 1 : 1;
        const exp = vip.dailyFreeVipExp(consecutive);
        if (!(exp > 0)) return fail();
        const granted = C.grantItems(s, [{ ItemId: 40, ItemNum: exp }]);
        if (!granted.length) return fail();
        v.signCount = consecutive;
        v.signTime = now;
        v.totalSignCount = Math.max(0, num(v.totalSignCount)) + 1;
        v.freeExpDay = today;
        v.signDayKey = today;
        C.save(s);
        const out = [];
        // 先刷新 RoleInfo.VipSignCount，再发奖励响应，客户端签到弹窗才能显示正确连续天数。
        if (typeof api.roleInfo === "function") {
          out.push(C.build("SCRoleInfoUpdate", { Role: api.roleInfo(s.player, s) }));
        }
        out.push(C.build("SCGetDailyFreeVipExp", { Items: granted }));
        C.pushItems(s, out);
        out.push(C.build("SCNotifyCounterChanged", vip.counterNotifyObj(s, now)));
        return out;
      }
    },
    privilegeNotify: privilegeNotifyObj,
    responseNames: {
      CSGetSubscribeInfoReq: "SCSubscribeInfoResp",
      CSSubscribeReq: "SCSubscribeInfoResp",
      CSOpSubscribeSettingReq: "SCSubscribeInfoResp",
      CSFeedSubscribeInfoReq: "SCFeedSubscribeInfoResp",
      CSFeedSubscribeReq: "SCFeedSubscribeResp",
      CSGetSurveyRewardReq: "SCGetSurveyRewardResp",
      CSPrivilegeCardFreeTry: "SCPrivilegeCardInfoNotify",
      CSReceivePrivilegeCardRewardReq: "SCReceivePrivilegeCardRewardResp",
      CSGetDailyVipReward: "SCGetDailyVipReward",
      CSGetDailyFreeVipExp: "SCGetDailyFreeVipExp"
    }
  };
};
