"use strict";
/*
 * 交易 / 社交扩展子系统聚合器。
 * 各子系统拆分为 social_*.js，统一挂载到 handlers.js 的显式派发表。
 */

const createCommon = require("./social_common");
const createAuction = require("./social_auction");
const createExchange = require("./social_exchange");
const createRedPacket = require("./social_redpacket");
const createShiTu = require("./social_shitu");
const createRankHighlight = require("./social_rank");
const createShare = require("./social_share");
const createCard = require("./social_card");
const createMail = require("./social_mail");

function createSocialHandlers(api) {
  if (!api.config) api.config = require("./config");
  if (!api.world) api.world = require("./world_state");
  const C = createCommon(api);
  const modules = [
    createAuction(api, C),
    createExchange(api, C),
    createRedPacket(api, C),
    createShiTu(api, C),
    createRankHighlight(api, C),
    createShare(api, C),
    createCard(api, C),
    createMail(api, C)
  ];
  const handlers = {};
  const responseNames = {};
  const extras = {};
  modules.forEach(function (mod) {
    if (mod && mod.handlers) {
      Object.keys(mod.handlers).forEach(function (k) { handlers[k] = mod.handlers[k]; });
    }
    if (mod && mod.responseNames) {
      Object.keys(mod.responseNames).forEach(function (k) { responseNames[k] = mod.responseNames[k]; });
    }
    if (mod && mod.privilegeNotify) extras.privilegeNotify = mod.privilegeNotify;
    if (mod && typeof mod.issuePacket === "function") extras.issuePacket = mod.issuePacket;
    if (mod && typeof mod.autoTrigger === "function") extras.autoTrigger = mod.autoTrigger;
  });

  // ---- 资料页 / 头像 / 个人宣言（4 条缺失协议） ----
  function profileHandlers() {
    function constRow() {
      try {
        const rows = C.table("constant_tbconstant");
        return rows[0] || {};
      } catch (e) {
        return {};
      }
    }

    function avatarOf(st) {
      if (!st || !st.player) return "";
      return String(st.player.avatarUrl || st.player.icon || "");
    }

    function lookupState(roleId) {
      const selfId = C.roleIdOf(C.store && typeof C.store.get === "function" ? C.store.get() : null);
      const rid = C.num(roleId);
      if (!(rid > 0)) return null;
      if (rid === selfId) {
        const cur = C.store && typeof C.store.get === "function" ? C.store.get() : null;
        return cur || null;
      }
      const entry = C.findRoleEntry(rid);
      return entry && entry.state ? entry.state : null;
    }

    return {
      CSBatchQueryRoleInfoReq: function (ctx, body) {
        const ids = Array.isArray(body && body.RoleIdList)
          ? body.RoleIdList.map(C.num).filter(function (n) { return n > 0; })
          : [];
        const seen = new Set();
        const infos = [];
        ids.forEach(function (rid) {
          if (seen.has(rid)) return;
          seen.add(rid);
          const st = lookupState(rid);
          if (!st || !st.player) return;
          infos.push(C.roleSimpleOfState(st, false));
        });
        return [C.build("SCBatchQueryRoleInfoResp", { RoleSimpleInfos: infos })];
      },

      CSSimplePlayerAvatarReq: function (ctx, body) {
        const ids = Array.isArray(body && body.RoleIdList)
          ? body.RoleIdList.map(C.num).filter(function (n) { return n > 0; })
          : [];
        const map = {};
        ids.forEach(function (rid) {
          const st = lookupState(rid);
          if (st && st.player) map[String(rid)] = avatarOf(st);
        });
        return [C.build("SCSimplePlayerAvatarResp", { RoleIconMap: map })];
      },

      CSAvatarSyncReq: function (ctx, body) {
        const s = C.store.get();
        const p = (s && s.player) || {};
        const current = String(p.avatarUrl || p.icon || "");
        const url = String((body && body.Url) || "").trim();
        const cr = constRow();
        const cooldownMs = Math.max(0, C.num(cr.show_wechat_avatar_refreshCD, 60000) || 60000);
        let cooldownEnd = C.num(p.avatarSyncCooldownEnd);
        const valid = url === "" || (url.length <= 512 && (/^https?:\/\/[^\s]+$/i.test(url) || /^(?:show_avatar_|icon_|avatar_|Pai_)[A-Za-z0-9_\-]+$/.test(url)));
        if (!valid) {
          return [C.build("SCAvatarSyncResp", { Url: current, CooldownEndTime: cooldownEnd, Status: 0 })];
        }
        const now = Date.now();
        // 冷却期间只允许保持当前头像，不允许再次修改。
        if (url !== current && cooldownEnd > now) {
          return [C.build("SCAvatarSyncResp", { Url: current, CooldownEndTime: cooldownEnd, Status: 0 })];
        }
        p.avatarUrl = url;
        p.icon = url;
        p.avatarSyncAt = now;
        p.avatarSyncCooldownEnd = now + cooldownMs;
        cooldownEnd = p.avatarSyncCooldownEnd;
        C.save(s);
        return [C.build("SCAvatarSyncResp", { Url: url, CooldownEndTime: cooldownEnd, Status: 1 })];
      },

      CSChangePersonalManifestoReq: function (ctx, body) {
        const s = C.store.get();
        const p = (s && s.player) || {};
        const maxLen = 120;
        const content = String((body && body.Content) || "").trim().slice(0, maxLen);
        p.manifesto = content;
        if (!s.social || typeof s.social !== "object") s.social = {};
        s.social.manifesto = content;
        C.save(s);
        return [C.build("SCChangePersonalManifestoResp", { Content: content })];
      }
    };
  }

  Object.assign(handlers, profileHandlers());
  Object.assign(responseNames, {
    CSBatchQueryRoleInfoReq: "SCBatchQueryRoleInfoResp",
    CSSimplePlayerAvatarReq: "SCSimplePlayerAvatarResp",
    CSAvatarSyncReq: "SCAvatarSyncResp",
    CSChangePersonalManifestoReq: "SCChangePersonalManifestoResp"
  });

  function loginPushes(s, ctx) {
    const out = [];
    const pushSafe = function (source, fn) {
      try {
        const frames = fn();
        if (Array.isArray(frames)) {
          frames.forEach(function (f) { if (f && f.name) out.push(f); });
        }
      } catch (e) {
        console.warn("[social_handlers] loginPushes " + source + " failed:", e && e.message);
      }
    };
    modules.forEach(function (mod, idx) {
      if (mod && typeof mod.loginPushes === "function") {
        pushSafe("module#" + idx, function () { return mod.loginPushes(s, ctx); });
      }
    });
    return out;
  }

  return {
    handlers: handlers,
    responseNames: responseNames,
    privilegeNotify: extras.privilegeNotify,
    issuePacket: extras.issuePacket,
    autoTrigger: extras.autoTrigger,
    loginPushes: loginPushes,
    common: C
  };
}

module.exports = createSocialHandlers;
