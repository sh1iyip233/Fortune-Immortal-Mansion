"use strict";
/* 登天塔 / 爬塔（climbing_tbclimbingport / chapter / milestone） */

module.exports = function createClimbingHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function portRows() {
    const rows = C.table("climbing_tbclimbingport").filter(function (r) { return num(r.id) > 0; });
    rows.sort(function (a, b) { return num(a.id) - num(b.id); });
    return rows;
  }

  function firstPortId() {
    const rows = portRows();
    return rows.length ? num(rows[0].id) : 10001;
  }

  function portRow(levelId) {
    const rows = portRows();
    return rows.find(function (r) { return num(r.id) === num(levelId); }) || null;
  }

  function portOrdinal(levelId) {
    const rows = portRows();
    const idx = rows.findIndex(function (r) { return num(r.id) === num(levelId); });
    if (idx >= 0) return idx + 1;
    const lv = num(levelId);
    return lv >= 10001 ? Math.max(1, lv - 10000) : 0;
  }

  function levelPassed(st, levelId) {
    const lv = num(levelId);
    if (!(lv > 0) || !portRow(lv)) return false;
    if (st.passedLevels.indexOf(lv) >= 0) return true;
    return portOrdinal(st.level) > portOrdinal(lv);
  }

  function chapters() {
    const rows = C.table("climbing_tbclimbingcharpter").slice();
    rows.sort(function (a, b) { return num(a.id) - num(b.id); });
    return rows;
  }

  function milestones() {
    return C.table("climbing_tbclimbingmilestone");
  }

  function climbingState(s) {
    const st = C.stateFor(s, "climbing", function () {
      return {
        level: firstPortId(),
        rewardedChapter: [],
        rewardedMilestone: [],
        rewardedPersonalMilestone: [],
        rewardedLevels: [],
        passedLevels: [],
        reports: [],
        winCount: 0,
        loseCount: 0
      };
    });
    if (!(num(st.level) > 0)) st.level = firstPortId();
    ["rewardedChapter", "rewardedMilestone", "rewardedPersonalMilestone", "rewardedLevels", "passedLevels", "reports"].forEach(function (k) {
      if (!Array.isArray(st[k])) st[k] = [];
    });
    return st;
  }

  function infoObj(s) {
    const st = climbingState(s);
    return {
      level: num(st.level),
      rewardedChapter: st.rewardedChapter.map(num),
      rewardedMilestone: st.rewardedMilestone.map(num),
      rewardedPersonalMilestone: st.rewardedPersonalMilestone.map(num)
    };
  }

  function nextPortId(levelId) {
    const row = portRow(levelId);
    if (row) {
      const next = num(row.next_id);
      if (next > 0 && portRow(next)) return next;
    }
    const rows = portRows();
    const idx = rows.findIndex(function (r) { return num(r.id) === num(levelId); });
    if (idx >= 0 && idx + 1 < rows.length) return num(rows[idx + 1].id);
    return num(levelId) > 0 ? num(levelId) + 1 : firstPortId();
  }

  function chapterPassed(st, chapter) {
    if (!chapter) return false;
    const group = Array.isArray(chapter.port_group) ? chapter.port_group : [];
    const lastPort = group.length ? num(group[group.length - 1]) : num(chapter.id) * 10000 + num(chapter.num);
    if (lastPort > 0) return portOrdinal(st.level) > portOrdinal(lastPort) || st.passedLevels.indexOf(lastPort) >= 0;
    return st.passedLevels.length >= num(chapter.num);
  }

  return {
    handlers: {
      CSClimbingGetInfoReq: function () {
        const s = store.get();
        return [{ name: "SCClimbingInfoResp", obj: { ClimbingInfo: infoObj(s) } }];
      },

      CSClimbingFightResultReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = climbingState(s);
        const level = num(b.level) || num(st.level);
        const result = num(b.roundResult);
        const out = [];
        let items = [];
        const row = portRow(level);
        // 非法层或越级挑战（高于当前进度的层）直接拒绝，不计奖不推进
        if (!row || portOrdinal(level) > portOrdinal(st.level)) {
          return [{
            name: "SCClimbingFightResultResp",
            obj: {
              level: level,
              roundResult: 0,
              Items: [],
              ClimbingInfo: infoObj(s),
              BattleReportUrl: ""
            }
          }];
        }
        let effectiveResult = 0;
        let firstClear = false;
        if (result === 1) {
          effectiveResult = 1;
          const alreadyPassed = st.passedLevels.indexOf(level) >= 0;
          if (!alreadyPassed) {
            firstClear = true;
            st.passedLevels.push(level);
            items = C.grantItems(s, row.reward);
            if (items.length) C.pushItems(s, out);
            if (st.rewardedLevels.indexOf(level) < 0) st.rewardedLevels.push(level);
            const next = nextPortId(level);
            if (portOrdinal(next) > portOrdinal(st.level)) st.level = next;
          }
          st.winCount = num(st.winCount) + 1;
        } else {
          st.loseCount = num(st.loseCount) + 1;
        }
        const reportUrl = "climbing-" + level + "-" + Date.now();
        st.reports.unshift({
          Combat: Math.round(typeof api.playerCombatScore === "function" ? api.playerCombatScore(s) : 1),
          Level: level,
          SoliderLevel: 1,
          WinLose: effectiveResult === 1 ? 1 : 0,
          ReportUrl: reportUrl,
          Battles: []
        });
        if (st.reports.length > 50) st.reports.length = 50;
        // 先评估并推送任务进度，再落盘，避免任务状态修改丢失
        if (firstClear && typeof api.evaluateTasks === "function") C.pushTasks(s, out);
        out.unshift({
          name: "SCClimbingFightResultResp",
          obj: {
            level: level,
            roundResult: effectiveResult,
            Items: items,
            ClimbingInfo: infoObj(s),
            BattleReportUrl: reportUrl
          }
        });
        C.save(s);
        return out;
      },

      CSClimbingGetRewardReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = climbingState(s);
        const rewardType = num(b.rewardType);
        const level = num(b.level) || num(st.level);
        const out = [];
        let items = [];
        if (rewardType === 1 || rewardType === 2 || rewardType === 3) {
          const ms = milestones();
          const bucket = rewardType === 3 ? st.rewardedPersonalMilestone : st.rewardedMilestone;
          let target = null;
          if (num(b.level) > 0) {
            target = ms.find(function (m) { return num(m.port_id) === level; }) || null;
          } else {
            target = ms.find(function (m) {
              return bucket.indexOf(num(m.id)) < 0 && levelPassed(st, num(m.port_id));
            }) || null;
          }
          if (target) {
            const id = num(target.id);
            const portId = num(target.port_id);
            if (bucket.indexOf(id) < 0 && levelPassed(st, portId)) {
              items = C.grantItems(s, target.reward);
              bucket.push(id);
            }
          }
        } else {
          const row = portRow(level);
          if (row && levelPassed(st, level) && st.rewardedLevels.indexOf(level) < 0) {
            items = C.grantItems(s, row.reward);
            st.rewardedLevels.push(level);
          }
        }
        if (items.length) C.pushItems(s, out);
        C.save(s);
        out.unshift({
          name: "SCClimbingGetRewardResp",
          obj: { rewardType: rewardType, level: level, Items: items, ClimbingInfo: infoObj(s) }
        });
        return out;
      },

      CSClimbingGetChapterRewardReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = climbingState(s);
        const chapterId = num(b.chapter);
        const chapter = chapters().find(function (c) { return num(c.id) === chapterId; }) || null;
        let items = [];
        if (chapter && st.rewardedChapter.indexOf(chapterId) < 0 && chapterPassed(st, chapter)) {
          items = C.grantItems(s, chapter.reward_b && chapter.reward_b.length ? chapter.reward_b : chapter.reward);
          st.rewardedChapter.push(chapterId);
        }
        const out = [];
        if (items.length) C.pushItems(s, out);
        C.save(s);
        out.unshift({
          name: "SCClimbingGetChapterRewardResp",
          obj: { chapter: chapterId, Items: items, ClimbingInfo: infoObj(s) }
        });
        return out;
      },

      CSClimbingQueryServerLevelInfoReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = climbingState(s);
        const level = num(b.level) || num(st.level);
        const targetOrd = portOrdinal(level);
        const states = C.rankedStates(function (x) { return climbingState(x).level; }, 50);
        const passed = states.filter(function (x) { return portOrdinal(climbingState(x.state).level) > targetOrd || num(climbingState(x.state).level) === level; });
        const allLevels = {};
        milestones().forEach(function (m) {
          const portId = num(m.port_id);
          if (portId > 0) {
            allLevels[portId] = states.filter(function (x) { return portOrdinal(climbingState(x.state).level) >= portOrdinal(portId); }).length;
          }
        });
        allLevels[level] = passed.length;
        return [{
          name: "SCClimbingQueryServerLevelInfoResp",
          obj: {
            level: level,
            passedCount: passed.length,
            passedPlayers: { Players: passed.map(function (x) { return C.playerSimple(x.state, { ClimbingLevel: climbingState(x.state).level }); }) },
            allLevels: allLevels
          }
        }];
      },

      CSClimbingQueryRankListReq: function () {
        const s = store.get();
        const states = C.rankedStates(function (x) { return climbingState(x).level * 1000000 + (typeof api.playerCombatScore === "function" ? api.playerCombatScore(x) : 0); }, 50);
        return [{
          name: "SCClimbingQueryRankListResp",
          obj: { info: { Players: states.map(function (x) { return C.playerSimple(x.state, { ClimbingLevel: climbingState(x.state).level }); }) } }
        }];
      },

      CSGetClimbingGameReportsReq: function () {
        const s = store.get();
        const st = climbingState(s);
        return [{
          name: "SCGetClimbingGameReportsResp",
          obj: { Reports: st.reports.slice(0, 30) }
        }];
      }
    },
    responseNames: {
      CSClimbingGetInfoReq: "SCClimbingInfoResp"
    }
  };
};
