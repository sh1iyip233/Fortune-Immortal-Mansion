"use strict";
/*
 * 分享 / 阅读分享内容 / 礼包码：
 * CSShareActionReq(V2)、CSReadShareContentReq、CSGetGiftCodeRewardsReq。
 */

const fs = require("fs");
const path = require("path");
const paths = require("./paths");

module.exports = function createShareHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  const DEFAULT_GIFT_CODES = [
    { code: "ZAOHUA666", type: "newbie", rewards: [[2, 100], [3, 1000]] },
    { code: "FORTUNE888", type: "fortune", rewards: [[2, 200], [13, 10]] },
    { code: "XIANFU2026", type: "xianfu", rewards: [[2, 300], [80007, 1]] }
  ];

  function shareState(s) {
    if (!s.share || typeof s.share !== "object") s.share = {};
    const st = s.share;
    if (!Array.isArray(st.actions)) st.actions = [];
    if (!st.invitees || typeof st.invitees !== "object") st.invitees = {};
    ["shareCount", "clickCount", "invitedCount"].forEach(function (k) {
      if (!Number.isFinite(Number(st[k]))) st[k] = 0;
    });
    return st;
  }

  function shareActionsStore() {
    const w = C.worldData();
    if (!Array.isArray(w.shareActions)) w.shareActions = [];
    return w.shareActions;
  }

  function handleShareAction(ctx, body, version) {
    const s = store.get();
    const selfId = C.roleIdOf(s);
    const shareRoleId = num(body && body.ShareRoleId);
    const clickRoleId = num(body && body.ClickRoleId) || selfId;
    const shareType = num(body && body.ShareType);
    const code = String((body && body.Code) || "");
    const params = (body && body.Params && typeof body.Params === "object") ? body.Params : {};
    const now = Date.now();
    const rec = {
      shareRoleId: shareRoleId,
      clickRoleId: clickRoleId,
      shareType: shareType,
      code: code,
      params: params,
      version: version,
      ts: now
    };
    const actions = shareActionsStore();
    actions.push(rec);
    if (actions.length > 500) actions.splice(0, actions.length - 500);

    const selfSh = shareState(s);
    if (shareRoleId > 0 && shareRoleId !== clickRoleId) {
      // 点击者记录被邀请来源
      selfSh.clickCount = num(selfSh.clickCount) + 1;
      if (!num(selfSh.invitedBy)) selfSh.invitedBy = shareRoleId;
      if (!Array.isArray(selfSh.inviteCodes)) selfSh.inviteCodes = [];
      if (code && selfSh.inviteCodes.indexOf(code) < 0) selfSh.inviteCodes.push(code);
      if (shareRoleId !== selfId) {
        C.mutateRole(shareRoleId, function (ts) {
          const sh = shareState(ts);
          sh.invitedCount = num(sh.invitedCount) + 1;
          sh.invitees[String(clickRoleId)] = {
            roleId: clickRoleId,
            name: s.player ? (s.player.name || "") : "",
            code: code,
            shareType: shareType,
            ts: now
          };
        });
      } else {
        selfSh.invitedCount = num(selfSh.invitedCount) + 1;
        selfSh.invitees[String(clickRoleId)] = {
          roleId: clickRoleId,
          code: code,
          shareType: shareType,
          ts: now
        };
      }
    } else if (shareRoleId === selfId || !shareRoleId) {
      selfSh.shareCount = num(selfSh.shareCount) + 1;
    } else {
      selfSh.shareCount = num(selfSh.shareCount) + 1;
    }
    if (version === 2 && params && Object.keys(params).length) selfSh.lastParams = params;
    C.save(s);
    C.saveWorld();
    return [C.build(version === 2 ? "SCShareActionRespV2" : "SCShareActionResp", {})];
  }

  function readTargetBarrenRecord(st, roleId) {
    if (!st) {
      return {
        ShareId: num(roleId),
        RegionId: 1,
        MetaId: 100,
        ArmyId: 1,
        Round: 1,
        Score: 0,
        Rewards: [],
        EventInfos: []
      };
    }
    const pve = st.pve && typeof st.pve === "object" ? st.pve : {};
    const bz = pve.barrenZoneWar && typeof pve.barrenZoneWar === "object" ? pve.barrenZoneWar : {};
    const combat = Math.max(1, Math.round(num(api.playerCombatScore ? api.playerCombatScore(st) : 1)));
    const events = Array.isArray(bz.personalEvents) ? bz.personalEvents.slice(-20) : [];
    return {
      RegionId: num(bz.selectRegionId) || 1,
      MetaId: 100,
      ArmyId: 1,
      Round: 1,
      Score: combat,
      Rewards: [],
      EventInfos: events,
      ShareId: num(roleId)
    };
  }

  function loadCodeDefs() {
    const map = new Map();
    function add(row) {
      if (!row || !row.code) return;
      const code = String(row.code).trim().toUpperCase();
      if (!code) return;
      const pairs = C.pairsToItems(row.rewards !== undefined ? row.rewards : row.reward);
      const type = String(row.type || code).toLowerCase();
      let expire = num(row.expire || row.expireTime || row.expire_time);
      if (expire > 0 && expire < 1e12) expire *= 1000;
      map.set(code, { code: code, type: type, rewards: pairs, expire: expire });
    }
    DEFAULT_GIFT_CODES.forEach(add);
    // 可选的本地下发礼包码文件（server/data/gift_codes.json）
    try {
      const file = paths.GIFT_CODES_PATH;
      if (fs.existsSync(file)) {
        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
        if (Array.isArray(raw)) raw.forEach(add);
        else if (raw && typeof raw === "object") {
          Object.keys(raw).forEach(function (k) {
            const v = raw[k];
            if (Array.isArray(v)) add({ code: k, type: k, rewards: v });
            else if (v && typeof v === "object") add(Object.assign({ code: k }, v));
          });
        }
      }
    } catch (e) {}
    return map;
  }

  function giftCodeState(s) {
    if (!s.giftCode || typeof s.giftCode !== "object") s.giftCode = {};
    const st = s.giftCode;
    if (!st.redeemedTypes || typeof st.redeemedTypes !== "object") st.redeemedTypes = {};
    if (!st.redeemedCodes || typeof st.redeemedCodes !== "object") st.redeemedCodes = {};
    return st;
  }

  return {
    handlers: {
      CSShareActionReq: function (ctx, body) {
        return handleShareAction(ctx, body, 1);
      },

      CSShareActionReqV2: function (ctx, body) {
        return handleShareAction(ctx, body, 2);
      },

      CSReadShareContentReq: function (ctx, body) {
        const s = store.get();
        const shareId = num(body && body.ShareId);
        let targetId = shareId;
        let targetState = null;
        if (targetId > 0) {
          targetState = targetId === C.roleIdOf(s) ? s : C.findRoleState(targetId);
        } else {
          targetId = C.roleIdOf(s);
          targetState = s;
        }
        const record = readTargetBarrenRecord(targetState, targetId);
        // Viewing a shared content counts as a share click for the sharer.
        if (shareId > 0 && shareId !== C.roleIdOf(s)) {
          C.mutateRole(shareId, function (ts) {
            const sh = shareState(ts);
            sh.clickCount = num(sh.clickCount) + 1;
          });
        }
        return [C.build("SCReadShareContentResp", {
          ShareId: shareId,
          BarrenZoneWarPersonalEventRecords: record
        })];
      },

      CSGetGiftCodeRewardsReq: function (ctx, body) {
        const s = store.get();
        const rawList = Array.isArray(body && body.CodeList) ? body.CodeList : [];
        const defs = loadCodeDefs();
        const st = giftCodeState(s);
        const now = Date.now();
        const items = [];
        const fail = [];
        const seen = new Set();
        rawList.forEach(function (raw) {
          const original = String(raw === undefined || raw === null ? "" : raw);
          const code = original.trim().toUpperCase();
          if (!code || seen.has(code)) {
            fail.push(original);
            return;
          }
          seen.add(code);
          const def = defs.get(code);
          if (!def || (def.expire > 0 && now > def.expire)) {
            fail.push(original);
            return;
          }
          if (st.redeemedCodes[code] || st.redeemedTypes[def.type]) {
            fail.push(original);
            return;
          }
          const granted = C.grantItems(s, def.rewards);
          if (!granted.length) {
            fail.push(original);
            return;
          }
          granted.forEach(function (it) { items.push(it); });
          st.redeemedCodes[code] = now;
          st.redeemedTypes[def.type] = { code: code, ts: now };
        });
        if (items.length || fail.length) C.save(s);
        const out = [C.build("SCGetGiftCodeRewardsResp", { Items: items, FailCodeList: fail })];
        if (items.length) C.pushItems(s, out);
        return out;
      }
    },
    responseNames: {
      CSShareActionReq: "SCShareActionResp",
      CSShareActionReqV2: "SCShareActionRespV2",
      CSReadShareContentReq: "SCReadShareContentResp",
      CSGetGiftCodeRewardsReq: "SCGetGiftCodeRewardsResp"
    }
  };
};
