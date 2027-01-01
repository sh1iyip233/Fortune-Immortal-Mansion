"use strict";
/* 天南行纪 / 格子探索事件 */

module.exports = function createTiannanHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function activityState(s, activityId) {
    const pve = C.ensurePve(s);
    if (!pve.tiannan || typeof pve.tiannan !== "object") pve.tiannan = { activities: {} };
    if (!pve.tiannan.activities || typeof pve.tiannan.activities !== "object") pve.tiannan.activities = {};
    const key = String(num(activityId, 1) || 1);
    if (!pve.tiannan.activities[key]) {
      const now = C.now();
      pve.tiannan.activities[key] = {
        activityId: num(activityId, 1) || 1,
        level: 1,
        exp: 0,
        ticketCount: 5,
        nextRecoverTime: now + 30 * 60 * 1000,
        sequence: 1,
        currentEvent: null,
        canCatchUp: true,
        journeyCount: 0,
        history: [],
        claimedTasks: []
      };
    }
    const st = pve.tiannan.activities[key];
    if (!Array.isArray(st.history)) st.history = [];
    if (!Array.isArray(st.claimedTasks)) st.claimedTasks = [];
    const now = C.now();
    if (now >= num(st.nextRecoverTime)) {
      const gain = Math.floor((now - num(st.nextRecoverTime)) / (30 * 60 * 1000)) + 1;
      st.ticketCount = Math.min(5, num(st.ticketCount) + gain);
      st.nextRecoverTime = now + 30 * 60 * 1000;
    }
    return st;
  }

  function infoObj(s, st) {
    return {
      ActivityId: num(st.activityId, 1),
      Level: num(st.level, 1),
      Exp: num(st.exp),
      TicketCount: num(st.ticketCount),
      NextRecoverTime: Math.floor(num(st.nextRecoverTime) / 1000),
      Sequence: num(st.sequence, 1),
      CurrentEvent: st.currentEvent || null,
      CanCatchUp: !!st.canCatchUp,
      JourneyCount: num(st.journeyCount)
    };
  }

  function newEvent(st, seq, activityId) {
    const base = num(seq, 1);
    const boxes = [
      { Uuid: "box-" + base + "-1", Rewards: [{ ItemId: 3, ItemNum: 800 + (base % 5) * 100 }, { ItemId: 4, ItemNum: 100 }] },
      { Uuid: "box-" + base + "-2", Rewards: [{ ItemId: 2, ItemNum: 5 }, { ItemId: 3, ItemNum: 500 }] }
    ];
    const bigPositions = [{ X: 2, Y: 2 }, { X: 3, Y: 1 }, { X: 1, Y: 3 }];
    const smallPositions = [{ X: 1, Y: 1 }, { X: 2, Y: 1 }, { X: 0, Y: 2 }, { X: 2, Y: 0 }];
    return {
      EventId: 70000 + base,
      Type: 1 + ((base - 1) % 3),
      IsSettled: false,
      Options: [{ Id: 1, Probability: 50 }, { Id: 2, Probability: 50 }],
      Boxes: boxes,
      BigRewardPositions: bigPositions,
      SmallRewardPositions: smallPositions,
      OpenedCells: [],
      SelectedOptionId: 0,
      OptionSuccess: false,
      SelectedBoxUuid: "",
      Rewards: [],
      Sequence: base
    };
  }

  function findEvent(st, seq) {
    if (st.currentEvent && (!seq || num(st.currentEvent.Sequence) === num(seq) || num(st.currentEvent.EventId) === num(seq))) return st.currentEvent;
    return st.history.find(function (e) { return num(e.Sequence) === num(seq) || num(e.EventId) === num(seq); }) || null;
  }

  function taskReward(taskId) {
    const base = Math.max(1, num(taskId) % 1000);
    return [
      { ItemId: 3, ItemNum: 300 + base * 5 },
      { ItemId: 4, ItemNum: 50 + base * 2 },
      { ItemId: 2, ItemNum: 2 + (base % 5) }
    ];
  }

  return {
    handlers: {
      CSTiannanInfoReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = activityState(s, b.ActivityId);
        C.save(s);
        return [{ name: "SCTiannanInfoResp", obj: { Info: infoObj(s, st) } }];
      },

      CSTiannanStartReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = activityState(s, b.ActivityId);
        const out = [];
        if (!st.currentEvent || st.currentEvent.IsSettled) {
          const expected = num(b.ExpectedSequence);
          // 禁止通过 ExpectedSequence 跳序列
          if (expected > 0 && expected !== num(st.sequence)) {
            return [{ name: "SCTiannanStartResp", obj: { Info: infoObj(s, st) } }];
          }
          // 开局必须拥有并扣除门票
          if (num(st.ticketCount) <= 0) {
            return [{ name: "SCTiannanStartResp", obj: { Info: infoObj(s, st) } }];
          }
          st.ticketCount = num(st.ticketCount) - 1;
          st.currentEvent = newEvent(st, st.sequence, st.activityId);
          st.journeyCount = num(st.journeyCount) + 1;
          C.save(s);
        }
        out.unshift({ name: "SCTiannanStartResp", obj: { Info: infoObj(s, st) } });
        return out;
      },

      CSTiannanOpenCellReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = activityState(s, b.ActivityId);
        const seq = num(b.EventSequence, num(st.sequence));
        const ev = st.currentEvent;
        if (!ev || ev.IsSettled || (num(b.EventSequence) > 0 && num(ev.Sequence) !== seq)) {
          return [{
            name: "SCTiannanOpenCellResp",
            obj: { EventSequence: num(ev && ev.Sequence, seq), OpenedCells: [] }
          }];
        }
        if (!Array.isArray(ev.OpenedCells)) ev.OpenedCells = [];
        const pos = b.Position || {};
        const x = num(pos.X), y = num(pos.Y);
        if (x < 0 || y < 0 || x > 4 || y > 4) {
          return [{
            name: "SCTiannanOpenCellResp",
            obj: { EventSequence: num(ev.Sequence, seq), OpenedCells: ev.OpenedCells.map(function (p) { return { X: num(p.X), Y: num(p.Y) }; }) }
          }];
        }
        const exists = ev.OpenedCells.some(function (p) { return num(p.X) === x && num(p.Y) === y; });
        if (!exists) {
          ev.OpenedCells.push({ X: x, Y: y });
          C.save(s);
        }
        return [{
          name: "SCTiannanOpenCellResp",
          obj: { EventSequence: num(ev.Sequence, seq), OpenedCells: ev.OpenedCells.map(function (p) { return { X: num(p.X), Y: num(p.Y) }; }) }
        }];
      },

      CSTiannanFinishReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = activityState(s, b.ActivityId);
        const seq = num(b.EventSequence, num(st.sequence));
        const ev = st.currentEvent;
        if (!ev || ev.IsSettled || (num(b.EventSequence) > 0 && num(ev.Sequence) !== seq)) {
          return [{ name: "SCTiannanFinishResp", obj: { Info: infoObj(s, st), Rewards: [] } }];
        }
        if (st.history.some(function (h) { return num(h.Sequence) === num(ev.Sequence); })) {
          return [{ name: "SCTiannanFinishResp", obj: { Info: infoObj(s, st), Rewards: [] } }];
        }
        const box = (ev.Boxes || []).find(function (x) { return String(x.Uuid) === String(b.BoxUuid); });
        // 无效 BoxUuid 直接拒绝，不得走兑底发奖
        if (!box) {
          return [{ name: "SCTiannanFinishResp", obj: { Info: infoObj(s, st), Rewards: [] } }];
        }
        ev.IsSettled = true;
        ev.SelectedOptionId = num(b.OptionId);
        ev.OptionSuccess = true;
        ev.SelectedBoxUuid = String(box.Uuid);
        if (Array.isArray(b.OpenedCells)) {
          if (!Array.isArray(ev.OpenedCells)) ev.OpenedCells = [];
          b.OpenedCells.forEach(function (p) {
            const x = num(p && p.X), y = num(p && p.Y);
            if (x < 0 || y < 0 || x > 4 || y > 4) return;
            if (!ev.OpenedCells.some(function (o) { return num(o.X) === x && num(o.Y) === y; })) {
              ev.OpenedCells.push({ X: x, Y: y });
            }
          });
        }
        ev.Rewards = C.grantItems(s, box.Rewards);
        st.exp = num(st.exp) + 100 + num(st.level, 1) * 20;
        while (num(st.exp) >= num(st.level, 1) * 100 && num(st.level, 1) < 100) {
          st.exp = num(st.exp) - num(st.level, 1) * 100;
          st.level = num(st.level, 1) + 1;
        }
        st.sequence = Math.max(num(st.sequence), num(ev.Sequence, seq)) + 1;
        if (st.currentEvent && num(st.currentEvent.Sequence) === num(ev.Sequence)) st.currentEvent = null;
        if (st.history.indexOf(ev) < 0) st.history.unshift(ev);
        if (st.history.length > 100) st.history.length = 100;
        const out = [];
        if (ev.Rewards.length) C.pushItems(s, out);
        C.save(s);
        out.unshift({
          name: "SCTiannanFinishResp",
          obj: { Info: infoObj(s, st), Rewards: ev.Rewards }
        });
        return out;
      },

      CSTiannanCatchUpReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = activityState(s, b.ActivityId);
        if (st.canCatchUp) {
          const expLevel = Math.max(1, Math.min(100, num(b.ExpectedLevel, num(st.level, 1))));
          if (expLevel > num(st.level, 1)) st.level = expLevel;
          const expSeq = num(b.ExpectedSequence);
          if (expSeq > num(st.sequence) && expSeq <= num(st.sequence) + 100) st.sequence = expSeq;
          st.exp = 0;
          st.currentEvent = null;
          st.canCatchUp = false;
          C.save(s);
        }
        return [{ name: "SCTiannanCatchUpResp", obj: { Info: infoObj(s, st) } }];
      },

      CSTiannanClaimTasksReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = activityState(s, b.ActivityId);
        const taskIds = Array.isArray(b.TaskIds) ? b.TaskIds.map(num).filter(function (n) { return n > 0; }) : [];
        const claimed = [];
        const rewards = [];
        taskIds.forEach(function (tid) {
          if (st.claimedTasks.indexOf(tid) >= 0) return;
          st.claimedTasks.push(tid);
          const grant = C.grantItems(s, taskReward(tid));
          grant.forEach(function (it) { rewards.push(it); });
          claimed.push(tid);
          st.exp = num(st.exp) + 50;
        });
        while (num(st.exp) >= num(st.level, 1) * 100 && num(st.level, 1) < 100) {
          st.exp = num(st.exp) - num(st.level, 1) * 100;
          st.level = num(st.level, 1) + 1;
        }
        const out = [];
        if (rewards.length) C.pushItems(s, out);
        C.save(s);
        out.unshift({
          name: "SCTiannanClaimTasksResp",
          obj: { Info: infoObj(s, st), Rewards: rewards, TaskIds: claimed }
        });
        return out;
      },

      CSTiannanHistoryReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = activityState(s, b.ActivityId);
        const before = num(b.Sequence);
        const count = Math.max(1, Math.min(50, num(b.Count, 20)));
        let records = st.history.slice().sort(function (a, bb) { return num(bb.Sequence) - num(a.Sequence); });
        if (before > 0) records = records.filter(function (e) { return num(e.Sequence) < before; });
        const page = records.slice(0, count);
        C.save(s);
        return [{
          name: "SCTiannanHistoryResp",
          obj: { Records: page, Eof: records.length <= page.length }
        }];
      }
    },
    responseNames: {}
  };
};
