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

  function loginPushes() {
    const out = [];
    try {
      const s = api.store.get();
      if (s) {
        const st = C.stateFor(s, "lingqi", function () {
          return { unlocked: [], gained: 100, used: 0, lingqiPoint: 100, lastTick: Math.floor(Date.now() / 1000), effectMap: {} };
        });
        out.push({
          name: "SCZongMenLingQiInfo",
          obj: {
            UnLockBookIds: (st.unlocked || []).map(Number),
            GainedBookPoints: Number(st.gained) || 0,
            UsedBookPoints: Number(st.used) || 0,
            EffectMap: st.effectMap || {},
            LastTickTimeStampSecond: Number(st.lastTick) || Math.floor(Date.now() / 1000),
            CurrentLingQiPoint: Number(st.lingqiPoint) || 0
          }
        });
      }
    } catch (e) {}
    return out;
  }

  return { handlers: handlers, responseNames: responseNames, loginPushes: loginPushes };
}

module.exports = createPveHandlers;
