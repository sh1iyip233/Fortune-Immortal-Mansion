"use strict";
/* PVE / 探索 / 跨服战争 子系统聚合器 */

const createCommon = require("./pve_common");
const createClimbing = require("./pve_climbing");
const createMaze = require("./pve_maze");
const createXutian = require("./pve_xutian");
const createTiannan = require("./pve_tiannan");
const createJingwei = require("./pve_jingwei");
const createBoss = require("./pve_boss");
const createWar = require("./pve_war");
const createMisc = require("./pve_misc");

function createPveHandlers(api) {
  if (!api.config) api.config = require("./config");
  const C = createCommon(api);
  const modules = [
    createClimbing(api, C),
    createMaze(api, C),
    createXutian(api, C),
    createTiannan(api, C),
    createJingwei(api, C),
    createBoss(api, C),
    createWar(api, C),
    createMisc(api, C)
  ];
  const handlers = {};
  const responseNames = {};
  modules.forEach(function (mod) {
    if (mod && mod.handlers) {
      Object.keys(mod.handlers).forEach(function (k) { handlers[k] = mod.handlers[k]; });
    }
    if (mod && mod.responseNames) {
      Object.keys(mod.responseNames).forEach(function (k) { responseNames[k] = mod.responseNames[k]; });
    }
  });

  function safePush(out, source, builder) {
    try {
      const frame = builder();
      if (frame && frame.name) out.push(frame);
    } catch (e) {
      console.warn("[pve_handlers] loginPushes " + source + " failed:", e && e.message);
    }
  }

  // 登录/重连状态推送：接受 (s, ctx)，s 为空时回退到当前存档。
  function loginPushes(s, ctx) {
    const out = [];
    let state = s;
    if (!state || typeof state !== "object" || !state.player) {
      try { state = api.store && typeof api.store.get === "function" ? api.store.get() : null; } catch (e) { state = null; }
    }
    if (!state) return out;
    safePush(out, "lingqi", function () {
      const st = C.stateFor(state, "lingqi", function () {
        return { unlocked: [], gained: 100, used: 0, lingqiPoint: 100, lastTick: Math.floor(Date.now() / 1000), effectMap: {} };
      });
      return {
        name: "SCZongMenLingQiInfo",
        obj: {
          UnLockBookIds: (st.unlocked || []).map(Number),
          GainedBookPoints: Number(st.gained) || 0,
          UsedBookPoints: Number(st.used) || 0,
          EffectMap: st.effectMap || {},
          LastTickTimeStampSecond: Number(st.lastTick) || Math.floor(Date.now() / 1000),
          CurrentLingQiPoint: Number(st.lingqiPoint) || 0
        }
      };
    });
    if (state.pve && state.pve.climbing && typeof state.pve.climbing === "object") {
      safePush(out, "climbing", function () {
        const cst = state.pve.climbing;
        return {
          name: "SCClimbingInfoResp",
          obj: {
            ClimbingInfo: {
              level: Number(cst.level) || 10001,
              rewardedChapter: (cst.rewardedChapter || []).map(Number),
              rewardedMilestone: (cst.rewardedMilestone || []).map(Number),
              rewardedPersonalMilestone: (cst.rewardedPersonalMilestone || []).map(Number)
            }
          }
        };
      });
    }
    if (state.pve && state.pve.tiannan && state.pve.tiannan.activities) {
      safePush(out, "tiannan", function () {
        const acts = state.pve.tiannan.activities;
        const key = Object.keys(acts)[0];
        const st = key ? acts[key] : null;
        if (!st || typeof st !== "object") return null;
        return {
          name: "SCTiannanInfoResp",
          obj: {
            Info: {
              ActivityId: Number(st.activityId) || 1,
              Level: Number(st.level) || 1,
              Exp: Number(st.exp) || 0,
              TicketCount: Number(st.ticketCount) || 0,
              NextRecoverTime: Math.floor((Number(st.nextRecoverTime) || 0) / 1000),
              Sequence: Number(st.sequence) || 1,
              CurrentEvent: st.currentEvent || undefined,
              CanCatchUp: !!st.canCatchUp,
              JourneyCount: Number(st.journeyCount) || 0
            }
          }
        };
      });
    }
    return out;
  }

  return { handlers: handlers, responseNames: responseNames, loginPushes: loginPushes };
}

module.exports = createPveHandlers;
