"use strict";
/* 秘境 / 迷宫（mijing_* 配置驱动的网格探索） */

module.exports = function createMazeHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function chapterRows() {
    return C.table("mijing_tbmijingchapter").filter(function (r) { return num(r.id) > 0; });
  }

  function chapterRow(cfgId) {
    const rows = chapterRows();
    const id = num(cfgId);
    if (id > 0) return rows.find(function (r) { return num(r.id) === id; }) || null;
    return rows[0] || null;
  }

  function floorRow(floorId) {
    return C.table("mijing_tbmijingfloor").find(function (r) { return num(r.floor) === num(floorId); }) || null;
  }

  function eventPool(type) {
    if (type === 2) return C.table("mijing_tbbattleevent");
    if (type === 3) return C.table("mijing_tbinteractionevent");
    if (type === 5) return C.table("mijing_tbcleanevent");
    return [];
  }

  function eventById(cellType, cfgId) {
    const rows = eventPool(cellType);
    return rows.find(function (r) { return num(r.id) === num(cfgId); }) || null;
  }

  function mazeState(s) {
    const st = C.stateFor(s, "maze", function () {
      return { chapters: {}, plays: {}, finishedTasks: [], fairyIds: {}, clearedChapters: {} };
    });
    if (!st.chapters || typeof st.chapters !== "object") st.chapters = {};
    if (!st.plays || typeof st.plays !== "object") st.plays = {};
    if (!Array.isArray(st.finishedTasks)) st.finishedTasks = [];
    if (!st.fairyIds || typeof st.fairyIds !== "object") st.fairyIds = {};
    if (!st.clearedChapters || typeof st.clearedChapters !== "object") st.clearedChapters = {};
    return st;
  }

  function hashInt(a, b, c) {
    let x = (num(a) * 73856093) ^ (num(b) * 19349663) ^ (num(c) * 83492791);
    x = Math.abs(x | 0);
    return x % 1000;
  }

  function buildLayer(chapter, layerIdx, existingFairyIds) {
    const floors = layerIdx <= 0 ? (chapter.floor || []) : (chapter.floor2 || chapter.floor || []);
    const floorId = num(floors[0]) || num(chapter.id);
    const row = floorRow(floorId);
    const size = Math.max(2, num(row ? row.size : chapter.size, 8));
    const cells = [];
    let eventCount = 0;
    let monsterCount = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let cellType = 0;
        let eventCfgId = 0;
        const isStart = x === 0 && y === 0;
        const isEnd = x === size - 1 && y === size - 1;
        if (isStart) {
          cellType = 1;
        } else if (isEnd) {
          cellType = 4;
        } else {
          const h = hashInt(chapter.id + layerIdx, x, y);
          if (h < 160) {
            cellType = 2;
            const pool = eventPool(2);
            if (pool.length) eventCfgId = num(pool[h % pool.length].id);
            monsterCount++;
            eventCount++;
          } else if (h < 260) {
            cellType = 3;
            const pool = eventPool(3);
            if (pool.length) eventCfgId = num(pool[(h - 160) % pool.length].id);
            eventCount++;
          } else if (h < 420) {
            cellType = 5;
            const pool = eventPool(5);
            if (pool.length) eventCfgId = num(pool[h % pool.length].id);
            eventCount++;
          }
        }
        cells.push({
          Point: { X: x, Y: y },
          CellType: cellType,
          EventCfgId: eventCfgId,
          VisibleState: isStart ? 2 : 0,
          CliSubState: 0
        });
      }
    }
    return {
      CfgLayerId: floorId,
      MazeWide: size,
      MazeHigh: size,
      Cells: cells,
      StartPoint: { X: 0, Y: 0 },
      EndPoint: { X: size - 1, Y: size - 1 },
      MonsterCount: monsterCount,
      _eventCount: eventCount
    };
  }

  function layerCount(chapter) {
    const total = (Array.isArray(chapter.floor) ? chapter.floor.length : 0) +
      (Array.isArray(chapter.floor2) ? chapter.floor2.length : 0);
    return Math.max(1, total);
  }

  function createPlay(s, chapter) {
    const layer = buildLayer(chapter, 0, []);
    const eventCount = layer._eventCount;
    delete layer._eventCount;
    const startFairyIds = Array.isArray(s.fairies) ? s.fairies.map(function (f) { return num(f.cfgId); }) : [];
    return {
      StartTimeMs: C.now(),
      PassedTimeMs: 0,
      CfgMazeChapterId: num(chapter.id),
      MazeBag: { CostItemMap: {}, BuffMap: {}, MiJingBuff: [], Assist: [] },
      NowLayer: layer,
      PlayerCurLayerIdx: 0,
      PlayerCurPoint: { X: layer.StartPoint.X, Y: layer.StartPoint.Y },
      TotalEventNum: eventCount,
      LeftEventNum: eventCount,
      GetRewardMap: {},
      FairyIds: startFairyIds,
      LayerConfigIds: (chapter.floor || []).concat(chapter.floor2 || []).map(num),
      clearedLayers: [],
      visitedLayers: [0]
    };
  }

  function getPlay(s, cfgChapterId) {
    const st = mazeState(s);
    const chapter = chapterRow(cfgChapterId);
    if (!chapter) return null;
    const id = num(chapter.id);
    if (!st.plays[String(id)]) st.plays[String(id)] = createPlay(s, chapter);
    return st.plays[String(id)];
  }

  function chapterInfoMap(s) {
    const st = mazeState(s);
    const map = {};
    chapterRows().forEach(function (row) {
      const id = num(row.id);
      const rec = st.chapters[String(id)] || {};
      map[id] = {
        CfgChapterId: id,
        TriggerMs: num(rec.triggerMs),
        PassedTimeMs: num(rec.passedTimeMs)
      };
    });
    return map;
  }

  function cellAt(play, x, y) {
    const cells = (play.NowLayer && play.NowLayer.Cells) || [];
    return cells.find(function (c) { return num(c.Point && c.Point.X) === num(x) && num(c.Point && c.Point.Y) === num(y); }) || null;
  }

  function revealRelated(play, x, y) {
    [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
      const cell = cellAt(play, x + d[0], y + d[1]);
      if (cell && cell.VisibleState !== 2) cell.VisibleState = 1;
    });
    const self = cellAt(play, x, y);
    if (self) self.VisibleState = 2;
  }

  function rewardForCell(cell) {
    if (!cell || !(num(cell.EventCfgId) > 0)) {
      if (cell && cell.CellType === 4) return [{ ItemId: 3, ItemNum: 500 }];
      return [];
    }
    const row = eventById(cell.CellType, cell.EventCfgId);
    if (!row) return [];
    if (cell.CellType === 2) return C.pairsToItems(row.reward);
    if (cell.CellType === 3) return C.pairsToItems(row.reward && row.reward.length ? row.reward : []);
    if (cell.CellType === 5) return C.pairsToItems(row.reward);
    return [];
  }

  function endCellOf(play) {
    if (!play || !play.NowLayer || !play.NowLayer.EndPoint) return null;
    return cellAt(play, play.NowLayer.EndPoint.X, play.NowLayer.EndPoint.Y);
  }

  function layerEndCleared(play) {
    const endCell = endCellOf(play);
    if (!endCell || num(endCell.CliSubState) !== 2) return false;
    const cur = play.PlayerCurPoint || {};
    return num(cur.X) === num(play.NowLayer.EndPoint.X) && num(cur.Y) === num(play.NowLayer.EndPoint.Y);
  }

  function markLayerCleared(play) {
    if (!Array.isArray(play.clearedLayers)) play.clearedLayers = [];
    const idx = num(play.PlayerCurLayerIdx);
    if (play.clearedLayers.indexOf(idx) < 0) play.clearedLayers.push(idx);
  }

  function allLayersCleared(play, chapter) {
    const total = layerCount(chapter);
    const cleared = Array.isArray(play.clearedLayers) ? play.clearedLayers : [];
    for (let i = 0; i < total; i++) {
      if (cleared.indexOf(i) < 0) return false;
    }
    return true;
  }

  function resolveInteract(s, play, x, y) {
    const cell = cellAt(play, x, y);
    if (!cell) return { cell: null, items: [], battleWin: false };
    const wasResolved = num(cell.CliSubState) === 2;
    let items = [];
    if (!wasResolved) {
      items = C.grantItems(s, rewardForCell(cell));
      if (num(cell.EventCfgId) > 0 || cell.CellType === 2 || cell.CellType === 3 || cell.CellType === 5) {
        if (play.LeftEventNum > 0) play.LeftEventNum = num(play.LeftEventNum) - 1;
        if (num(cell.EventCfgId) > 0) {
          const key = String(cell.EventCfgId);
          play.GetRewardMap[key] = num(play.GetRewardMap[key]) + 1;
        }
      }
      cell.CliSubState = 2;
    }
    if (cell.CellType === 4 || (play.NowLayer && play.NowLayer.EndPoint &&
        num(cell.Point.X) === num(play.NowLayer.EndPoint.X) &&
        num(cell.Point.Y) === num(play.NowLayer.EndPoint.Y))) {
      markLayerCleared(play);
    }
    return { cell: cell, items: items, battleWin: cell.CellType === 2 };
  }

  function knownTaskIds() {
    const set = {};
    chapterRows().forEach(function (c) {
      if (Array.isArray(c.task)) c.task.forEach(function (id) { set[String(num(id))] = true; });
    });
    C.table("mijing_tbmijingtask").forEach(function (r) {
      const id = num(r && (r.id !== undefined ? r.id : r.key));
      if (id > 0) set[String(id)] = true;
    });
    return set;
  }

  return {
    handlers: {
      CSSMazeQueryChapterInfoMap: function () {
        const s = store.get();
        const st = mazeState(s);
        const now = C.now();
        chapterRows().forEach(function (row) {
          const id = String(num(row.id));
          if (!st.chapters[id]) st.chapters[id] = { triggerMs: now, passedTimeMs: 0 };
          else if (!(num(st.chapters[id].triggerMs) > 0)) st.chapters[id].triggerMs = now;
        });
        C.save(s);
        return [{ name: "SCSMazeQueryChapterInfoMap", obj: { ChapterInfoMap: chapterInfoMap(s) } }];
      },

      CSSMazeQueryChapterPlayData: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const play = getPlay(s, num(b.CfgChapterId));
        if (!play) return [{ name: "SCSMazeQueryChapterPlayData", obj: { PlayData: {} } }];
        const st = mazeState(s);
        const id = String(num(play.CfgMazeChapterId));
        if (!st.chapters[id]) st.chapters[id] = { triggerMs: C.now(), passedTimeMs: 0 };
        C.save(s);
        return [{ name: "SCSMazeQueryChapterPlayData", obj: { PlayData: play } }];
      },

      CSSMazeMove: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const play = getPlay(s, num(b.CfgChapterId));
        if (!play) return [{ name: "SCSMazeMove", obj: { PlayData: {}, Path: [], InteractData: {} } }];
        const cur = play.PlayerCurPoint || { X: 0, Y: 0 };
        const tx = num(b.X);
        const ty = num(b.Y);
        const target = cellAt(play, tx, ty);
        const dist = Math.abs(tx - num(cur.X)) + Math.abs(ty - num(cur.Y));
        const path = [];
        let interactData = null;
        // 仅允许相邻格子单步移动，禁止越界/瞬移
        if (target && dist === 1) {
          play.PassedTimeMs = num(play.PassedTimeMs) + 500;
          play.PlayerCurPoint = { X: tx, Y: ty };
          revealRelated(play, tx, ty);
          path.push({ X: num(cur.X), Y: num(cur.Y) }, { X: tx, Y: ty });
          if (target.CellType !== 1 && num(target.CliSubState) !== 2) {
            interactData = { PlayData: play, Items: [], InteractCell: target, IsBattleWin: false };
          }
          C.save(s);
        }
        return [{ name: "SCSMazeMove", obj: { PlayData: play, Path: path, InteractData: interactData || {} } }];
      },

      CSSMazeInteract: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const play = getPlay(s, num(b.CfgChapterId));
        if (!play) return [{ name: "SCSMazeInteract", obj: { PlayData: {}, Items: [], InteractCell: {}, IsBattleWin: false } }];
        const x = num(b.X);
        const y = num(b.Y);
        const cur = play.PlayerCurPoint || { X: 0, Y: 0 };
        const cell = cellAt(play, x, y);
        const dist = Math.abs(x - num(cur.X)) + Math.abs(y - num(cur.Y));
        const out = [];
        let resolved = { cell: null, items: [], battleWin: false };
        // 仅允许交互身边/当前格，禁止远程交互终点或远端事件
        if (cell && dist <= 1) {
          revealRelated(play, x, y);
          resolved = resolveInteract(s, play, x, y);
          if (resolved.items.length) C.pushItems(s, out);
          C.save(s);
        }
        out.unshift({
          name: "SCSMazeInteract",
          obj: {
            PlayData: play,
            Items: resolved.items,
            InteractCell: resolved.cell || { Point: { X: x, Y: y }, CellType: 0, EventCfgId: 0, VisibleState: 0, CliSubState: 0 },
            IsBattleWin: !!resolved.battleWin
          }
        });
        return out;
      },

      CSSMazeCliSetSubState: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const play = getPlay(s, num(b.CfgChapterId));
        if (!play) return [{ name: "SCSMazeCliSetSubState", obj: { PlayData: {} } }];
        const x = num(b.X);
        const y = num(b.Y);
        const cell = cellAt(play, x, y);
        const cur = play.PlayerCurPoint || { X: 0, Y: 0 };
        const dist = Math.abs(x - num(cur.X)) + Math.abs(y - num(cur.Y));
        const sub = num(b.SubState, 1);
        if (cell && dist <= 1 && sub >= 0 && sub <= 2) {
          // 已结算格子不允许客户端回退状态，防止重复交互刷奖
          if (!(num(cell.CliSubState) === 2 && sub !== 2)) {
            cell.CliSubState = sub;
            C.save(s);
          }
        }
        return [{ name: "SCSMazeCliSetSubState", obj: { PlayData: play } }];
      },

      CSSMazeChoiceLayer: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const chapter = chapterRow(num(b.CfgChapterId));
        const play = chapter ? getPlay(s, num(chapter.id)) : null;
        if (!chapter || !play) return [{ name: "SCSMazeChoiceLayer", obj: { PlayData: {} } }];
        const layerIdx = num(b.LayerIdx);
        const maxIdx = layerCount(chapter) - 1;
        const curIdx = num(play.PlayerCurLayerIdx);
        if (layerIdx < 0 || layerIdx > maxIdx) {
          return [{ name: "SCSMazeChoiceLayer", obj: { PlayData: play } }];
        }
        // 同层重复选择不重置层与事件；只能逐层推进且必须先清完当前层终点
        if (layerIdx === curIdx) {
          return [{ name: "SCSMazeChoiceLayer", obj: { PlayData: play } }];
        }
        if (layerIdx === curIdx + 1 && layerEndCleared(play)) {
          markLayerCleared(play);
          const layer = buildLayer(chapter, layerIdx, play.FairyIds || []);
          const eventCount = layer._eventCount;
          delete layer._eventCount;
          play.PlayerCurLayerIdx = layerIdx;
          play.NowLayer = layer;
          play.PlayerCurPoint = { X: layer.StartPoint.X, Y: layer.StartPoint.Y };
          play.TotalEventNum = eventCount;
          play.LeftEventNum = eventCount;
          play.GetRewardMap = {};
          if (!Array.isArray(play.visitedLayers)) play.visitedLayers = [0];
          if (play.visitedLayers.indexOf(layerIdx) < 0) play.visitedLayers.push(layerIdx);
          C.save(s);
        }
        return [{ name: "SCSMazeChoiceLayer", obj: { PlayData: play } }];
      },

      CSSMazeDestoryChapter: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const chapter = chapterRow(num(b.CfgChapterId));
        if (!chapter) return [{ name: "SCSMazeDestoryChapter", obj: { Items: [], ChapterInfoMap: chapterInfoMap(s) } }];
        const id = num(chapter.id);
        const st = mazeState(s);
        const out = [];
        let items = [];
        // 首通奖仅发一次；且必须真实清完各层终点
        if (!st.clearedChapters[String(id)]) {
          const play = getPlay(s, id);
          if (play && allLayersCleared(play, chapter) && layerEndCleared(play)) {
            items = C.grantItems(s, chapter.reward_preview);
            st.clearedChapters[String(id)] = true;
            st.chapters[String(id)] = {
              triggerMs: num(st.chapters[String(id)] && st.chapters[String(id)].triggerMs, C.now()),
              passedTimeMs: num(play.PassedTimeMs)
            };
            const endCell = endCellOf(play);
            if (endCell) {
              endCell.VisibleState = 2;
              endCell.CliSubState = 2;
            }
            const chapterTasks = Array.isArray(chapter.task) ? chapter.task.map(num) : [];
            chapterTasks.forEach(function (tid) {
              if (tid > 0 && st.finishedTasks.indexOf(tid) < 0) st.finishedTasks.push(tid);
            });
            if (items.length) C.pushItems(s, out);
            C.save(s);
          }
        }
        out.unshift({
          name: "SCSMazeDestoryChapter",
          obj: { Items: items, ChapterInfoMap: chapterInfoMap(s) }
        });
        return out;
      },

      CSMazeResetChapter: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const chapter = chapterRow(num(b.CfgChapterId));
        if (!chapter) return [{ name: "SCMazeResetChapter", obj: { CfgChapterId: 0 } }];
        const id = num(chapter.id);
        const st = mazeState(s);
        delete st.plays[String(id)];
        st.chapters[String(id)] = { triggerMs: 0, passedTimeMs: 0 };
        C.save(s);
        return [{ name: "SCMazeResetChapter", obj: { CfgChapterId: id } }];
      },

      CSMazeTaskQuery: function () {
        const s = store.get();
        const st = mazeState(s);
        return [
          { name: "SCMazeTasks", obj: { FinishedTaskIds: st.finishedTasks.map(num) } },
          { name: "SCMazeTaskQuery", obj: {} }
        ];
      },

      CSMazeTaskCommit: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const st = mazeState(s);
        const taskId = num(b.TaskId);
        const ids = [];
        const valid = knownTaskIds();
        if (taskId > 0 && valid[String(taskId)] && st.finishedTasks.indexOf(taskId) < 0) {
          st.finishedTasks.push(taskId);
          ids.push(taskId);
        }
        C.save(s);
        return [
          { name: "SCMazeTaskCommit", obj: { TaskIds: ids } },
          { name: "SCMazeTasks", obj: { FinishedTaskIds: st.finishedTasks.map(num) } }
        ];
      },

      CSMSazeSetBattleFairysReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const play = getPlay(s, num(b.CfgChapterId));
        if (!play) return [{ name: "CSMazeSetBattleFairysResp", obj: { PlayData: {} } }];
        if (Array.isArray(b.FairyIds)) {
          const owned = new Set((Array.isArray(s.fairies) ? s.fairies : []).map(function (f) { return num(f && f.cfgId); }).filter(function (n) { return n > 0; }));
          play.FairyIds = b.FairyIds.map(num).filter(function (n) { return n > 0 && (owned.size === 0 || owned.has(n)); });
          const st = mazeState(s);
          st.fairyIds[String(num(play.CfgMazeChapterId))] = play.FairyIds.slice();
          C.save(s);
        }
        return [{ name: "CSMazeSetBattleFairysResp", obj: { PlayData: play } }];
      }
    },
    responseNames: {
      CSMSazeSetBattleFairysReq: "CSMazeSetBattleFairysResp",
      CSMazeTaskQuery: "SCMazeTasks"
    }
  };
};
