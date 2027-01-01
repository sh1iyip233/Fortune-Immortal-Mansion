"use strict";
/*
 * 飞升大厅（天马飞升 / 竞速夺魁）玩法服务端实现。
 *
 * 覆盖协议：
 *   CSFeishengInfoReq / MatchReq / LeaveMatchReq1 / CreateRoomReq /
 *   JoinRoomReq / RoomOperateReq / SelectDiscipleReq / PlayCardsReq /
 *   GetRewardReqV2 / ExitLobbyReq / CSPlayerFeiSheng / ReconnectReq1 /
 *   LobbyHeartbeatReq / SendEmojiReq / ShareRoomReq
 *
 * 配置表：feisheng_tbfeishengconstant / level / stage / card / cardscore /
 *        disciple / item / rankreward
 * 跨账号房间与匹配队列落在 world_state.feisheng，角色书签落在 s.cross.feisheng。
 */

function createFeisheng(api, C) {
  const store = api.store;
  const DEFAULT_DAILY_FREE = 3;
  const ROOM_TTL_SEC = 1800;
  const ROOM_MAX_PLAYERS = 4;
  const ROOM_STATUS_LOBBY = 1;
  const ROOM_STATUS_ROUND_SELECT = 2;
  const ROOM_STATUS_ROUND_RACING = 5;
  const ROOM_STATUS_FINAL_SETTLEMENT = 7;

  function fsWorld() {
    const w = C.world.data();
    if (!w.feisheng || typeof w.feisheng !== "object") {
      w.feisheng = { nextRoomId: 9001, rooms: {}, waiters: [], season: { id: 1, startTimeMs: Math.floor(Date.now() / 1000) } };
    }
    const fw = w.feisheng;
    if (!fw.rooms || typeof fw.rooms !== "object") fw.rooms = {};
    if (!Array.isArray(fw.waiters)) fw.waiters = [];
    if (!fw.season || typeof fw.season !== "object") fw.season = { id: 1, startTimeMs: Math.floor(Date.now() / 1000) };
    if (!Number.isFinite(Number(fw.nextRoomId)) || Number(fw.nextRoomId) < 9001) fw.nextRoomId = 9001;
    if (!fw.players || typeof fw.players !== "object") fw.players = {};
    return fw;
  }

  function constRow() {
    const rows = C.table("feisheng_tbfeishengconstant");
    return rows[0] || {};
  }

  function levelRows() {
    return C.table("feisheng_tbfeishenglevel").slice().sort(function (a, b) { return C.num(a.id) - C.num(b.id); });
  }

  function stageRows() {
    return C.table("feisheng_tbfeishengstage").slice().sort(function (a, b) { return C.num(a.id) - C.num(b.id); });
  }

  function stageRow(stageId) {
    const rows = stageRows();
    return rows.find(function (r) { return C.num(r.id) === C.num(stageId); }) || rows[0] || null;
  }

  function cardRows() {
    return C.table("feisheng_tbfeishengcard");
  }

  function discipleRows() {
    return C.table("feisheng_tbfeishengdisciple");
  }

  function discipleRow(id) {
    const rows = discipleRows();
    return rows.find(function (r) { return C.num(r.id) === C.num(id); }) || rows[0] || null;
  }

  function rankRewardRows() {
    return C.table("feisheng_tbfeishengrankreward");
  }

  function rankRewardPairsFor(rank) {
    const r = C.num(rank);
    if (!(r > 0)) return [];
    const row = rankRewardRows().find(function (x) {
      const itv = Array.isArray(x.interval) ? x.interval : [0, 0];
      return r >= C.num(itv[0]) && r <= C.num(itv[1]);
    });
    return row && Array.isArray(row.rewards) ? row.rewards : [];
  }

  function cardScoreRows() {
    return C.table("feisheng_tbfeishengcardscore");
  }

  function levelFromExp(exp) {
    const rows = levelRows();
    let lvl = 1;
    const e = Math.max(0, C.num(exp));
    rows.forEach(function (r) {
      const need = C.num(r.upgrade_exp, 0);
      if (need > 0 && e >= need) lvl = Math.max(lvl, C.num(r.id, 1));
    });
    return lvl;
  }

  function roleState(s) {
    const st = C.ensureCross(s, "feisheng", function () { return {}; });
    if (!Number.isFinite(Number(st.level)) || Number(st.level) < 1) st.level = 1;
    if (!Number.isFinite(Number(st.exp)) || Number(st.exp) < 0) st.exp = 0;
    if (!Array.isArray(st.rewardedLevels)) st.rewardedLevels = [];
    if (!Number.isFinite(Number(st.dailyFreeCount))) st.dailyFreeCount = DEFAULT_DAILY_FREE;
    if (!Number.isFinite(Number(st.dailyBuyCount))) st.dailyBuyCount = 0;
    if (!st.dailyDay) st.dailyDay = "";
    if (!Number.isFinite(Number(st.lastWelfareTime))) st.lastWelfareTime = 0;
    if (!st.lastWelfareDay) st.lastWelfareDay = "";
    if (!Number.isFinite(Number(st.currentRoomId))) st.currentRoomId = 0;
    if (!Number.isFinite(Number(st.roomDeadTimestamp))) st.roomDeadTimestamp = 0;
    if (!Number.isFinite(Number(st.selectedDiscipleId)) || Number(st.selectedDiscipleId) <= 0) st.selectedDiscipleId = C.num((discipleRows()[0] || {}).id, 1) || 1;
    if (!Number.isFinite(Number(st.matchQueueStageId))) st.matchQueueStageId = 0;
    if (!Number.isFinite(Number(st.lastEmojiMs))) st.lastEmojiMs = 0;
    if (!st.finished || typeof st.finished !== "object") st.finished = {};
    return st;
  }

  function ensureDaily(st, nowSec) {
    const day = C.todayKey(nowSec * 1000);
    if (st.dailyDay !== day) {
      st.dailyDay = day;
      st.dailyFreeCount = DEFAULT_DAILY_FREE;
      st.dailyBuyCount = 0;
      return true;
    }
    return false;
  }

  function userInfoObj(s) {
    const nowSec = C.nowSec();
    const st = roleState(s);
    ensureDaily(st, nowSec);
    st.level = Math.max(C.num(st.level, 1) || 1, levelFromExp(st.exp));
    return {
      Level: C.num(st.level, 1) || 1,
      Exp: C.num(st.exp),
      RewardedLevels: st.rewardedLevels.map(C.num),
      DailyFreeCount: C.num(st.dailyFreeCount),
      DailyBuyCount: C.num(st.dailyBuyCount),
      LastWelfareTime: C.num(st.lastWelfareTime),
      CurrentRoomId: C.num(st.currentRoomId),
      RoomDeadTimestamp: C.num(st.roomDeadTimestamp)
    };
  }

  function cleanupRooms(nowSec) {
    const fw = fsWorld();
    let changed = false;
    Object.keys(fw.rooms).forEach(function (k) {
      const room = fw.rooms[k];
      if (!room || typeof room !== "object") { delete fw.rooms[k]; changed = true; return; }
      if (C.num(room.deadTimestamp) > 0 && nowSec >= C.num(room.deadTimestamp)) {
        delete fw.rooms[k];
        changed = true;
      }
    });
    if (fw.waiters.length) {
      const kept = fw.waiters.filter(function (w) { return w && C.num(w.enqueuedMs) > 0 && (nowSec * 1000 - C.num(w.enqueuedMs)) < 10 * 60 * 1000; });
      if (kept.length !== fw.waiters.length) { fw.waiters = kept; changed = true; }
    }
    if (changed) C.saveWorld();
  }

  function findRoomByCode(code) {
    const fw = fsWorld();
    const target = String(code == null ? "" : code).trim();
    if (!target) return null;
    return Object.keys(fw.rooms).map(function (k) { return fw.rooms[k]; }).find(function (r) {
      return r && String(r.roomCode) === target;
    }) || null;
  }

  function currentRoomFor(s, st) {
    const fw = fsWorld();
    const rid = C.roleIdOf(s);
    if (st.currentRoomId > 0) {
      const room = fw.rooms[String(st.currentRoomId)];
      if (room && room.players && room.players.some(function (p) { return C.num(p.roleId) === rid; })) return room;
      st.currentRoomId = 0;
      st.roomDeadTimestamp = 0;
    }
    // 兜底：通过世界房间列表找回（迁服/重连场景）
    const found = Object.keys(fw.rooms).map(function (k) { return fw.rooms[k]; }).find(function (r) {
      return r && Array.isArray(r.players) && r.players.some(function (p) { return C.num(p.roleId) === rid; });
    }) || null;
    if (found) {
      st.currentRoomId = C.num(found.roomId);
      st.roomDeadTimestamp = C.num(found.deadTimestamp);
    }
    return found;
  }

  function roomPlayerObj(p) {
    return {
      RoleId: C.num(p.roleId),
      IsReady: !!p.isReady,
      IsWatching: !!p.isWatching,
      Pos: C.num(p.pos),
      SelectedDiscipleId: C.num(p.selectedDiscipleId, 1) || 1,
      WinCount: C.num(p.winCount),
      Level: C.num(p.level, 1) || 1,
      WatchingPos: C.num(p.watchingPos)
    };
  }

  function roomInfoObj(room) {
    if (!room) return null;
    return {
      RoomId: C.num(room.roomId),
      OwnerRoleId: C.num(room.ownerRoleId),
      StageId: C.num(room.stageId, 1) || 1,
      Status: C.num(room.status),
      Players: (room.players || []).map(roomPlayerObj),
      DeadTimestamp: C.num(room.deadTimestamp),
      RoomCode: String(room.roomCode || ""),
      RoomType: C.num(room.type)
    };
  }

  function buildSnapshot(room) {
    if (!room || !room.snapshot) return null;
    return room.snapshot;
  }

  function makePlayer(s, roomId, pos, isBot, roleSt) {
    if (isBot) {
      return {
        roleId: -(920000 + roomId * 10 + pos),
        name: "天机·飞升对手",
        isReady: true,
        isWatching: false,
        pos: pos,
        selectedDiscipleId: C.num((discipleRows()[pos % Math.max(1, discipleRows().length)] || {}).id, 1) || 1,
        winCount: 0,
        level: 1,
        watchingPos: 0,
        cardPointCnt: 0,
        usedCardUids: [],
        isBot: true
      };
    }
    return {
      roleId: C.roleIdOf(s),
      name: (s.player && s.player.name) || ("道友" + C.roleIdOf(s)),
      isReady: false,
      isWatching: false,
      pos: pos,
      selectedDiscipleId: C.num(roleSt.selectedDiscipleId, 1) || 1,
      winCount: 0,
      level: C.num(roleSt.level, 1) || 1,
      watchingPos: 0,
      cardPointCnt: 0,
      usedCardUids: [],
      isBot: false
    };
  }

  function spendEntryCost(s, stage, st, nowSec) {
    ensureDaily(st, nowSec);
    if (C.num(st.dailyFreeCount) > 0) {
      st.dailyFreeCount = C.num(st.dailyFreeCount) - 1;
      return { ok: true, usedFree: true };
    }
    const ticketId = C.num(constRow().feisheng_ticket_id, 167) || 167;
    const cost = Math.max(1, C.num(stage && stage.cost, 100) || 100);
    if (!C.consumeItem(s, ticketId, cost)) return { ok: false, error: 2, ticketId: ticketId, cost: cost };
    st.dailyBuyCount = C.num(st.dailyBuyCount) + 1;
    return { ok: true, usedFree: false, ticketId: ticketId, cost: cost };
  }

  function createRoom(s, stage, roomType, st, nowMs) {
    const fw = fsWorld();
    const nowSec = Math.floor(nowMs / 1000);
    cleanupRooms(nowSec);
    let roomId = Math.max(9001, C.num(fw.nextRoomId, 9001));
    while (fw.rooms[String(roomId)]) roomId++;
    fw.nextRoomId = roomId + 1;
    const roleId = C.roleIdOf(s);
    const roomCode = String(100000 + (roomId % 900000));
    const room = {
      roomId: roomId,
      ownerRoleId: roleId,
      stageId: C.num(stage.id, 1) || 1,
      type: roomType,
      status: roomType === 0 ? ROOM_STATUS_ROUND_SELECT : ROOM_STATUS_LOBBY,
      roomCode: roomCode,
      deadTimestamp: nowSec + ROOM_TTL_SEC,
      createdAtMs: nowMs,
      players: [makePlayer(s, roomId, 0, false, st)],
      resultByRole: {},
      snapshot: null,
      kicked: [],
      shareCount: 0,
      lastEmoji: null
    };
    if (roomType === 0) {
      // 匹配模式自动补入一名镜像对手，保证单机也可跑通整局
      room.players[0].isReady = true;
      const bot = makePlayer(null, roomId, 1, true, st);
      bot.selectedDiscipleId = C.num(bot.selectedDiscipleId, 1) || 1;
      room.players.push(bot);
    }
    fw.rooms[String(roomId)] = room;
    st.currentRoomId = roomId;
    st.roomDeadTimestamp = room.deadTimestamp;
    C.saveWorld();
    return room;
  }

  function simulateRoomRace(room) {
    const stage = stageRow(room.stageId) || {};
    const nowMs = C.nowMs();
    const players = room.players || [];
    const scored = players.map(function (p, i) {
      const dRow = discipleRow(p.selectedDiscipleId) || {};
      const accel = C.num(dRow.accelerate, 4.5);
      const speedLimit = C.num(dRow.speed_limit, 15);
      const base = accel * 100 + speedLimit * 10 + C.num(p.cardPointCnt, 0);
      // 确定性微扰避免完全并列
      const jitter = Math.abs(C.num(p.roleId)) % 7;
      return { p: p, idx: i, score: base + jitter };
    });
    scored.sort(function (a, b) { return (b.score - a.score) || (a.p.roleId - b.p.roleId); });
    const resultByRole = {};
    const battlePlayers = [];
    scored.forEach(function (item, idx) {
      const rank = idx + 1;
      const p = item.p;
      p.finalRank = rank;
      const rewardKey = "number_" + Math.min(4, rank) + "_reward";
      const expKey = "number_" + Math.min(4, rank) + "_exp";
      let rewardPairs = Array.isArray(stage[rewardKey]) ? stage[rewardKey] : [];
      if (!rewardPairs.length) rewardPairs = rankRewardPairsFor(rank);
      const expGain = C.num(stage[expKey], Math.max(0, 40 - (rank - 1) * 10));
      const rewards = C.pairsToItems(rewardPairs);
      resultByRole[String(p.roleId)] = {
        roleId: C.num(p.roleId),
        rank: rank,
        exp: expGain,
        rewards: rewards,
        claimed: !!p.isBot,
        timeMs: nowMs
      };
      battlePlayers.push({
        RoleId: C.num(p.roleId),
        CurrentPosition: Math.max(0, 880 - rank * 120),
        FinishTimeMs: nowMs + rank * 1200,
        HandCards: [],
        ActiveBuffs: [],
        Rank: rank,
        IsFinished: true,
        CardLimit: C.num((discipleRow(p.selectedDiscipleId) || {}).card_limit, 8) || 8,
        TotalScore: Math.round(item.score),
        RoundResults: [{ DiscipleId: C.num(p.selectedDiscipleId, 1) || 1, FinishTimeMs: nowMs + rank * 1200, RoundRank: rank }],
        FinalRank: rank,
        Rewards: rewards.map(function (it) { return { ItemId: it.ItemId, Count: it.ItemNum }; }),
        LevelExp: expGain,
        SelectedDiscipleId: C.num(p.selectedDiscipleId, 1) || 1,
        Level: C.num(p.level, 1) || 1,
        Speed: Math.round(C.num((discipleRow(p.selectedDiscipleId) || {}).accelerate, 4.5) * 100) / 100,
        SpeedLimit: C.num((discipleRow(p.selectedDiscipleId) || {}).speed_limit, 15),
        CardPointCnt: C.num(p.cardPointCnt)
      });
    });
    room.resultByRole = resultByRole;
    room.rankByRole = {};
    Object.keys(resultByRole).forEach(function (rid) { room.rankByRole[rid] = resultByRole[rid].rank; });
    room.snapshot = {
      Status: ROOM_STATUS_FINAL_SETTLEMENT,
      StatusEndTime: Math.floor(room.deadTimestamp || (nowMs / 1000 + ROOM_TTL_SEC)),
      Round: 1,
      Players: battlePlayers,
      BattleStartTimeMs: nowMs,
      Event: 0
    };
    room.status = ROOM_STATUS_FINAL_SETTLEMENT;
    room.finishedAtMs = nowMs;
    return resultByRole;
  }

  function flushRoomResults(s) {
    const fw = fsWorld();
    const rid = C.roleIdOf(s);
    const st = roleState(s);
    const granted = [];
    let changed = false;
    Object.keys(fw.rooms).forEach(function (k) {
      const room = fw.rooms[k];
      if (!room || !room.resultByRole) return;
      const res = room.resultByRole[String(rid)];
      if (!res || res.claimed) return;
      res.claimed = true;
      res.claimedAtMs = C.nowMs();
      const items = C.pairsToItems(res.rewards || []);
      let got = [];
      if (items.length) got = C.grantItems(s, items);
      const expGain = C.num(res.exp);
      st.exp = C.num(st.exp) + expGain;
      const oldLv = C.num(st.level, 1) || 1;
      st.level = Math.max(oldLv, levelFromExp(st.exp));
      st.finished[String(room.roomId)] = {
        roomId: C.num(room.roomId),
        rank: C.num(res.rank),
        exp: expGain,
        items: items,
        timeMs: res.timeMs
      };
      if (C.num(res.rank) === 1) {
        const me = (room.players || []).find(function (p) { return C.num(p.roleId) === rid; });
        if (me) me.winCount = C.num(me.winCount) + 1;
      }
      got.forEach(function (it) { granted.push(it); });
      changed = true;
    });
    if (changed) {
      C.saveWorld();
      C.save(s);
    }
    return granted;
  }

  function removeWaiter(roleId) {
    const fw = fsWorld();
    const before = fw.waiters.length;
    fw.waiters = fw.waiters.filter(function (w) { return C.num(w && w.roleId) !== C.num(roleId); });
    return fw.waiters.length !== before;
  }

  function pairOrQueueMatch(s, stage, st, nowMs) {
    const fw = fsWorld();
    const rid = C.roleIdOf(s);
    const other = fw.waiters.find(function (w) {
      return w && C.num(w.roleId) !== rid && C.num(w.stageId) === C.num(stage.id);
    }) || null;
    if (other) {
      fw.waiters = fw.waiters.filter(function (w) { return C.num(w && w.roleId) !== C.num(other.roleId); });
      const room = createRoom(s, stage, 0, st, nowMs);
      // 复用真人对手信息
      const botIdx = room.players.findIndex(function (p) { return p.isBot; });
      const otherEntry = C.realRoleEntry(other.roleId);
      const otherS = otherEntry ? otherEntry.state : null;
      const otherFei = otherS ? roleState(otherS) : null;
      const humanOpp = {
        roleId: C.num(other.roleId),
        name: (otherEntry && otherEntry.name) || other.name || ("道友" + C.num(other.roleId)),
        isReady: true,
        isWatching: false,
        pos: 1,
        selectedDiscipleId: C.num(otherFei && otherFei.selectedDiscipleId, 1) || 1,
        winCount: 0,
        level: C.num(otherFei && otherFei.level, 1) || 1,
        watchingPos: 0,
        cardPointCnt: 0,
        usedCardUids: [],
        isBot: false,
        key: otherEntry ? otherEntry.key : ""
      };
      if (botIdx >= 0) room.players[botIdx] = humanOpp;
      else room.players.push(humanOpp);
      C.saveWorld();
      return { room: room, matchedReal: true };
    }
    fw.waiters.push({ roleId: rid, stageId: C.num(stage.id), enqueuedMs: nowMs, name: (s.player && s.player.name) || "" });
    const room = createRoom(s, stage, 0, st, nowMs);
    return { room: room, matchedReal: false };
  }

  const handlers = {
    CSFeishengInfoReq: function (ctx, body) {
      const s = store.get();
      cleanupRooms(C.nowSec());
      const roomGot = flushRoomResults(s);
      const st = roleState(s);
      ensureDaily(st, C.nowSec());
      C.save(s);
      const out = [C.buildResponse("SCFeishengInfoResp", { UserInfo: userInfoObj(s) })];
      if (roomGot.length) C.pushItems(s, out);
      return out;
    },

    CSFeishengMatchReq: function (ctx, body) {
      const s = store.get();
      const nowMs = C.nowMs();
      const nowSec = Math.floor(nowMs / 1000);
      cleanupRooms(nowSec);
      const stage = stageRow(C.num(body && body.StageId, 1) || 1);
      if (!stage) return [C.buildResponse("SCFeishengMatchResp", { Error: 1 })];
      const st = roleState(s);
      ensureDaily(st, nowSec);
      st.level = Math.max(C.num(st.level, 1) || 1, levelFromExp(st.exp));
      if (C.num(st.level) < C.num(stage.level_unlock, 1)) {
        return [C.buildResponse("SCFeishengMatchResp", { Error: 2, RoomInfo: roomInfoObj(currentRoomFor(s, st)) || undefined })];
      }
      const active = currentRoomFor(s, st);
      if (active && (active.status === ROOM_STATUS_LOBBY || active.status === ROOM_STATUS_ROUND_SELECT || active.status === ROOM_STATUS_ROUND_RACING)) {
        return [C.buildResponse("SCFeishengMatchResp", { Error: 0, RoomInfo: roomInfoObj(active) })];
      }
      const costRes = spendEntryCost(s, stage, st, nowSec);
      if (!costRes.ok) return [C.buildResponse("SCFeishengMatchResp", { Error: costRes.error || 1 })];
      const paired = pairOrQueueMatch(s, stage, st, nowMs);
      st.matchQueueStageId = C.num(stage.id);
      C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCFeishengMatchResp", { Error: 0, RoomInfo: roomInfoObj(paired.room) })];
    },

    CSFeishengLeaveMatchReq1: function (ctx, body) {
      const s = store.get();
      const nowSec = C.nowSec();
      cleanupRooms(nowSec);
      const st = roleState(s);
      const rid = C.roleIdOf(s);
      removeWaiter(rid);
      st.matchQueueStageId = 0;
      const room = currentRoomFor(s, st);
      if (room && room.status <= ROOM_STATUS_ROUND_SELECT && room.type === 0) {
        delete fsWorld().rooms[String(room.roomId)];
        st.currentRoomId = 0;
        st.roomDeadTimestamp = 0;
        C.saveWorld();
        C.save(s);
        return [C.buildResponse("SCFeishengLeaveMatchResp1", { Error: 0 })];
      }
      C.save(s);
      return [C.buildResponse("SCFeishengLeaveMatchResp1", { Error: 1 })];
    },

    CSFeishengCreateRoomReq: function (ctx, body) {
      const s = store.get();
      const nowMs = C.nowMs();
      const nowSec = Math.floor(nowMs / 1000);
      cleanupRooms(nowSec);
      const stage = stageRow(C.num(body && body.StageId, 1) || 1);
      if (!stage) return [C.buildResponse("SCFeishengCreateRoomResp", { Error: 1 })];
      const st = roleState(s);
      ensureDaily(st, nowSec);
      st.level = Math.max(C.num(st.level, 1) || 1, levelFromExp(st.exp));
      if (C.num(st.level) < C.num(stage.level_unlock, 1)) {
        return [C.buildResponse("SCFeishengCreateRoomResp", { Error: 2 })];
      }
      const active = currentRoomFor(s, st);
      if (active && C.num(active.status) < ROOM_STATUS_FINAL_SETTLEMENT) {
        return [C.buildResponse("SCFeishengCreateRoomResp", { Error: 3, RoomInfo: roomInfoObj(active) })];
      }
      const costRes = spendEntryCost(s, stage, st, nowSec);
      if (!costRes.ok) return [C.buildResponse("SCFeishengCreateRoomResp", { Error: costRes.error || 1 })];
      const room = createRoom(s, stage, 1, st, nowMs);
      C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCFeishengCreateRoomResp", { Error: 0, RoomInfo: roomInfoObj(room) })];
    },

    CSFeishengJoinRoomReq: function (ctx, body) {
      const s = store.get();
      const nowMs = C.nowMs();
      const nowSec = Math.floor(nowMs / 1000);
      cleanupRooms(nowSec);
      const fw = fsWorld();
      const room = findRoomByCode(body && body.RoomCode);
      if (!room) return [C.buildResponse("SCFeishengJoinRoomResp1", { Error: 1 })];
      if (C.num(room.deadTimestamp) <= nowSec) return [C.buildResponse("SCFeishengJoinRoomResp1", { Error: 4 })];
      const rid = C.roleIdOf(s);
      const st = roleState(s);
      const existingPlayer = (room.players || []).find(function (p) { return C.num(p.roleId) === rid; });
      if (existingPlayer) {
        st.currentRoomId = C.num(room.roomId);
        st.roomDeadTimestamp = C.num(room.deadTimestamp);
        C.save(s);
        return [C.buildResponse("SCFeishengJoinRoomResp1", { Error: 0, RoomInfo: roomInfoObj(room) })];
      }
      if (C.num(room.status) !== ROOM_STATUS_LOBBY) return [C.buildResponse("SCFeishengJoinRoomResp1", { Error: 5 })];
      if ((room.players || []).length >= ROOM_MAX_PLAYERS) return [C.buildResponse("SCFeishengJoinRoomResp1", { Error: 3 })];
      const cur = currentRoomFor(s, st);
      if (cur && C.num(cur.roomId) !== C.num(room.roomId)) {
        // 离开旧大厅房
        if (cur.status <= ROOM_STATUS_ROUND_SELECT) {
          cur.players = (cur.players || []).filter(function (p) { return C.num(p.roleId) !== rid; });
          if (!cur.players.length) delete fw.rooms[String(cur.roomId)];
        } else {
          return [C.buildResponse("SCFeishengJoinRoomResp1", { Error: 6 })];
        }
      }
      const pos = (room.players || []).length;
      const p = makePlayer(s, room.roomId, pos, false, st);
      p.isReady = false;
      room.players.push(p);
      st.currentRoomId = C.num(room.roomId);
      st.roomDeadTimestamp = C.num(room.deadTimestamp);
      C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCFeishengJoinRoomResp1", { Error: 0, RoomInfo: roomInfoObj(room) })];
    },

    CSFeishengRoomOperateReq: function (ctx, body) {
      const s = store.get();
      const nowMs = C.nowMs();
      const nowSec = Math.floor(nowMs / 1000);
      cleanupRooms(nowSec);
      const st = roleState(s);
      const rid = C.roleIdOf(s);
      const room = currentRoomFor(s, st);
      if (!room) return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 1 })];
      const b = body || {};
      const me = (room.players || []).find(function (p) { return C.num(p.roleId) === rid; }) || null;
      const isOwner = C.num(room.ownerRoleId) === rid;
      if (b.Ready !== undefined && b.Ready !== null) {
        if (!me) return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 2 })];
        const val = (b.Ready && typeof b.Ready === "object" && typeof b.Ready.Value === "boolean") ? b.Ready.Value : !!b.Ready;
        me.isReady = !!val;
        C.saveWorld();
        return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 0 })];
      }
      if (b.Start !== undefined && b.Start !== null) {
        if (!isOwner) return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 3 })];
        if (C.num(room.status) >= ROOM_STATUS_ROUND_RACING) return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 4 })];
        // 单人居自动补机器人
        if ((room.players || []).length < 2) {
          const bot = makePlayer(null, room.roomId, (room.players || []).length, true, st);
          room.players.push(bot);
        }
        const resultByRole = simulateRoomRace(room);
        const myRes = resultByRole[String(rid)] || null;
        const got = flushRoomResults(s);
        C.saveWorld();
        C.save(s);
        const out = [C.buildResponse("SCFeishengRoomOperateResp", { Error: 0 })];
        if (myRes) {
          out.push(C.buildResponse("SCNotifyFeishengResult", {
            FinalRank: C.num(myRes.rank),
            Rewards: (myRes.rewards || []).map(function (it) { return { ItemId: it.ItemId, ItemNum: it.ItemNum }; }),
            AddExp: C.num(myRes.exp),
            Rounds: room.snapshot && room.snapshot.Players ? room.snapshot.Players.filter(function (p) { return C.num(p.RoleId) === rid; }).map(function (p) {
              return { RoundRank: C.num(myRes.rank), TimeMs: C.nowMs(), Score: C.num(p.TotalScore), DiscipleId: C.num(p.SelectedDiscipleId) };
            }) : []
          }));
        }
        if (got.length) C.pushItems(s, out);
        return out;
      }
      if (b.Kick !== undefined && b.Kick !== null) {
        if (!isOwner) return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 3 })];
        const targetId = C.num(b.Kick && b.Kick.TargetRoleId);
        if (!(targetId > 0) || targetId === rid) return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 5 })];
        const idx = (room.players || []).findIndex(function (p) { return C.num(p.roleId) === targetId; });
        if (idx < 0) return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 6 })];
        room.players.splice(idx, 1);
        room.kicked = Array.isArray(room.kicked) ? room.kicked : [];
        room.kicked.push(targetId);
        const targetEntry = C.realRoleEntry(targetId);
        if (targetEntry && targetEntry.state) {
          const tst = roleState(targetEntry.state);
          if (C.num(tst.currentRoomId) === C.num(room.roomId)) {
            tst.currentRoomId = 0;
            tst.roomDeadTimestamp = 0;
          }
        }
        C.saveWorld();
        return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 0 })];
      }
      if (b.SwitchToWatch !== undefined && b.SwitchToWatch !== null) {
        if (!me) return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 2 })];
        me.isWatching = true;
        C.saveWorld();
        return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 0 })];
      }
      if (b.SwitchToPlay !== undefined && b.SwitchToPlay !== null) {
        if (!me) return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 2 })];
        me.isWatching = false;
        if (b.SwitchToPlay && Number.isFinite(Number(b.SwitchToPlay.Pos))) me.pos = C.num(b.SwitchToPlay.Pos);
        C.saveWorld();
        return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 0 })];
      }
      if (b.WatchChangeTarget !== undefined && b.WatchChangeTarget !== null) {
        if (!me) return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 2 })];
        me.watchingPos = C.num(b.WatchChangeTarget && b.WatchChangeTarget.TargetRoleId);
        C.saveWorld();
        return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 0 })];
      }
      if (b.Exit !== undefined && b.Exit !== null) {
        room.players = (room.players || []).filter(function (p) { return C.num(p.roleId) !== rid; });
        if (C.num(room.ownerRoleId) === rid && room.players.length) {
          room.ownerRoleId = C.num(room.players[0].roleId);
          room.players[0].pos = 0;
        }
        if (!room.players.length) delete fsWorld().rooms[String(room.roomId)];
        st.currentRoomId = 0;
        st.roomDeadTimestamp = 0;
        C.saveWorld();
        C.save(s);
        return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 0 })];
      }
      return [C.buildResponse("SCFeishengRoomOperateResp", { Error: 7 })];
    },

    CSFeishengSelectDiscipleReq: function (ctx, body) {
      const s = store.get();
      const discipleId = C.num(body && body.DiscipleId);
      const rows = discipleRows();
      const hit = rows.find(function (r) { return C.num(r.id) === discipleId; });
      if (!hit) return [C.buildResponse("SCFeishengSelectDiscipleResp", { Error: 1 })];
      const st = roleState(s);
      st.selectedDiscipleId = discipleId;
      const room = currentRoomFor(s, st);
      if (room) {
        const me = (room.players || []).find(function (p) { return C.num(p.roleId) === C.roleIdOf(s); });
        if (me) me.selectedDiscipleId = discipleId;
        C.saveWorld();
      }
      C.save(s);
      return [C.buildResponse("SCFeishengSelectDiscipleResp", { Error: 0 })];
    },

    CSFeishengPlayCardsReq: function (ctx, body) {
      const s = store.get();
      const nowSec = C.nowSec();
      cleanupRooms(nowSec);
      const st = roleState(s);
      const room = currentRoomFor(s, st);
      if (!room) return [C.buildResponse("SCFeishengPlayCardsResp", { Error: 1 })];
      if (C.num(room.status) !== ROOM_STATUS_ROUND_SELECT && C.num(room.status) !== ROOM_STATUS_ROUND_RACING) {
        return [C.buildResponse("SCFeishengPlayCardsResp", { Error: 2 })];
      }
      const me = (room.players || []).find(function (p) { return C.num(p.roleId) === C.roleIdOf(s); });
      if (!me) return [C.buildResponse("SCFeishengPlayCardsResp", { Error: 3 })];
      const uids = (Array.isArray(body && body.CardUids) ? body.CardUids : []).map(C.num).filter(function (n) { return n > 0; });
      if (!uids.length) return [C.buildResponse("SCFeishengPlayCardsResp", { Error: 4 })];
      const rows = cardRows();
      if (!rows.length) return [C.buildResponse("SCFeishengPlayCardsResp", { Error: 5 })];
      const maxUid = Math.max(rows.length, 12);
      const used = Array.isArray(me.usedCardUids) ? me.usedCardUids : (me.usedCardUids = []);
      let gain = 0;
      const played = [];
      for (let i = 0; i < uids.length; i++) {
        const uid = uids[i];
        if (uid < 1 || uid > maxUid) return [C.buildResponse("SCFeishengPlayCardsResp", { Error: 5 })];
        if (used.indexOf(uid) >= 0) return [C.buildResponse("SCFeishengPlayCardsResp", { Error: 6 })];
        const row = rows[(uid - 1) % rows.length] || rows[0];
        gain += Math.max(0, C.num(row.score_effect, 0));
        played.push(uid);
      }
      played.forEach(function (uid) { used.push(uid); });
      // 连携出牌额外积分取自 feisheng_tbfeishengcardscore 配置
      const csRows = cardScoreRows();
      if (csRows.length) {
        const comboRow = csRows[Math.min(csRows.length - 1, played.length - 1)] || csRows[0];
        gain += Math.max(0, C.num(comboRow && comboRow.score, 0));
      }
      me.cardPointCnt = C.num(me.cardPointCnt) + gain;
      C.saveWorld();
      return [C.buildResponse("SCFeishengPlayCardsResp", { Error: 0 })];
    },

    CSFeishengGetRewardReqV2: function (ctx, body) {
      const s = store.get();
      const nowMs = C.nowMs();
      const nowSec = Math.floor(nowMs / 1000);
      const type = C.num(body && body.Type, 0);
      const st = roleState(s);
      ensureDaily(st, nowSec);
      st.level = Math.max(C.num(st.level, 1) || 1, levelFromExp(st.exp));
      const roomGot = flushRoomResults(s);
      const items = [];
      if (type === 0) {
        // FS_REWARD_LEVEL：领取已达到等级且存在 gifts 的等级礼包（按配置表）
        const rows = levelRows().filter(function (r) {
          return C.num(r.id) <= C.num(st.level, 1) && Array.isArray(r.gifts) && r.gifts.length > 0;
        });
        rows.forEach(function (r) {
          const lv = C.num(r.id);
          if (st.rewardedLevels.indexOf(lv) >= 0) return;
          C.pairsToItems(r.gifts).forEach(function (it) { items.push(it); });
          st.rewardedLevels.push(lv);
        });
        if (!items.length) {
          const outNo = [C.buildResponse("SCFeishengGetRewardResp", { Error: 1, Items: [] })];
          if (roomGot.length) C.pushItems(s, outNo);
          return outNo;
        }
        C.grantItems(s, items);
        C.save(s);
        const out = [C.buildResponse("SCFeishengGetRewardResp", { Error: 0, Items: items })];
        if (items.length || roomGot.length) C.pushItems(s, out);
        return out;
      }
      if (type === 1) {
        // FS_REWARD_WELFARE：每日福利（每日一次，去重）
        const day = C.todayKey(nowMs);
        if (st.lastWelfareDay === day && C.num(st.lastWelfareTime) > 0) {
          const outDup = [C.buildResponse("SCFeishengGetRewardResp", { Error: 1, Items: [] })];
          if (roomGot.length) C.pushItems(s, outDup);
          return outDup;
        }
        const ticketId = C.num(constRow().feisheng_ticket_id, 167) || 167;
        const rewardPairs = [[ticketId, 20]];
        C.pairsToItems(rewardPairs).forEach(function (it) { items.push(it); });
        st.lastWelfareTime = nowSec;
        st.lastWelfareDay = day;
        C.grantItems(s, items);
        C.save(s);
        const out = [C.buildResponse("SCFeishengGetRewardResp", { Error: 0, Items: items })];
        if (items.length || roomGot.length) C.pushItems(s, out);
        return out;
      }
      const outBad = [C.buildResponse("SCFeishengGetRewardResp", { Error: 1, Items: [] })];
      if (roomGot.length) C.pushItems(s, outBad);
      return outBad;
    },

    CSFeishengExitLobbyReq: function (ctx, body) {
      const s = store.get();
      const st = roleState(s);
      const rid = C.roleIdOf(s);
      removeWaiter(rid);
      st.matchQueueStageId = 0;
      const room = currentRoomFor(s, st);
      if (room && C.num(room.status) <= ROOM_STATUS_ROUND_SELECT) {
        room.players = (room.players || []).filter(function (p) { return C.num(p.roleId) !== rid; });
        if (!room.players.length) delete fsWorld().rooms[String(room.roomId)];
        else if (C.num(room.ownerRoleId) === rid) room.ownerRoleId = C.num(room.players[0].roleId);
        st.currentRoomId = 0;
        st.roomDeadTimestamp = 0;
      }
      C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCFeishengExitLobbyResp", {})];
    },

    CSPlayerFeiSheng: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const st = roleState(s);
      st.playerAscended = true;
      st.ascendedAtMs = C.nowMs();
      const fw = fsWorld();
      fw.players[String(rid)] = {
        roleId: rid,
        name: (s.player && s.player.name) || ("道友" + rid),
        serverId: C.serverIdOf(s),
        timeMs: C.nowMs()
      };
      C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCError", { ErrCode: 0, ErrMessage: "", DebugMessage: "" })];
    },

    CSFeishengReconnectReq1: function (ctx, body) {
      const s = store.get();
      const nowSec = C.nowSec();
      cleanupRooms(nowSec);
      const st = roleState(s);
      const granted = flushRoomResults(s);
      const room = currentRoomFor(s, st);
      const out = [];
      if (!room || (C.num(room.deadTimestamp) > 0 && nowSec >= C.num(room.deadTimestamp))) {
        st.currentRoomId = 0;
        st.roomDeadTimestamp = 0;
        C.save(s);
        out.push(C.buildResponse("SCFeishengReconnectResp1", { Error: 0, InRoom: false }));
        return out;
      }
      C.save(s);
      const resp = C.buildResponse("SCFeishengReconnectResp1", {
        Error: 0,
        InRoom: true,
        RoomInfo: roomInfoObj(room)
      });
      if (room.snapshot) resp.obj.Snapshot = buildSnapshot(room);
      out.push(resp);
      if (granted.length) C.pushItems(s, out);
      return out;
    },

    CSFeishengLobbyHeartbeatReq: function (ctx, body) {
      const s = store.get();
      const nowSec = C.nowSec();
      cleanupRooms(nowSec);
      const st = roleState(s);
      st.lastHeartbeatMs = C.nowMs();
      const room = currentRoomFor(s, st);
      if (st.currentRoomId > 0 && !room) {
        st.currentRoomId = 0;
        st.roomDeadTimestamp = 0;
      }
      C.save(s);
      return [C.buildResponse("SCFeishengLobbyHeartbeatResp", {})];
    },

    CSFeishengSendEmojiReq: function (ctx, body) {
      const s = store.get();
      const nowMs = C.nowMs();
      const emojiId = C.num(body && body.EmojiId);
      if (!(emojiId > 0)) return [C.buildResponse("SCFeishengSendEmojiResp", { Error: 3 })];
      const st = roleState(s);
      const room = currentRoomFor(s, st);
      if (!room) return [C.buildResponse("SCFeishengSendEmojiResp", { Error: 1 })];
      const cdSec = Math.max(0, C.num(constRow().feisheng_emoji_cd, 5));
      if (cdSec > 0 && C.num(st.lastEmojiMs) > 0 && (nowMs - C.num(st.lastEmojiMs)) < cdSec * 1000) {
        return [C.buildResponse("SCFeishengSendEmojiResp", { Error: 2 })];
      }
      st.lastEmojiMs = nowMs;
      room.lastEmoji = { senderRoleId: C.roleIdOf(s), emojiId: emojiId, timestampMs: nowMs };
      C.saveWorld();
      C.save(s);
      return [
        C.buildResponse("SCFeishengSendEmojiResp", { Error: 0 }),
        C.buildResponse("SCNotifyFeishengEmoji", { SenderRoleId: C.roleIdOf(s), EmojiId: emojiId, Timestamp: nowMs })
      ];
    },

    CSFeishengShareRoomReq: function (ctx, body) {
      const s = store.get();
      const st = roleState(s);
      const room = currentRoomFor(s, st);
      if (room) {
        room.shareCount = C.num(room.shareCount) + 1;
        C.saveWorld();
      }
      return [C.buildResponse("SCFeishengShareRoomResp", {})];
    }
  };

  function loginPushes(s) {
    const out = [];
    try {
      cleanupRooms(C.nowSec());
      flushRoomResults(s);
      const st = roleState(s);
      ensureDaily(st, C.nowSec());
      out.push(C.buildResponse("SCFeishengInfoResp", { UserInfo: userInfoObj(s) }));
      const room = currentRoomFor(s, st);
      if (room) {
        const rec = C.buildResponse("SCFeishengReconnectResp1", { Error: 0, InRoom: true, RoomInfo: roomInfoObj(room) });
        if (room.snapshot) rec.obj.Snapshot = buildSnapshot(room);
        out.push(rec);
      }
    } catch (e) {
      console.warn("[cross_feisheng] loginPushes failed:", e && e.message ? e.message : e);
    }
    return out;
  }

  return {
    handlers: handlers,
    loginPushes: loginPushes,
    responseNames: {
      CSFeishengLeaveMatchReq1: "SCFeishengLeaveMatchResp1",
      CSFeishengJoinRoomReq: "SCFeishengJoinRoomResp1",
      CSFeishengReconnectReq1: "SCFeishengReconnectResp1",
      CSPlayerFeiSheng: "SCError"
    },
    state: { roleState: roleState, levelFromExp: levelFromExp }
  };
}

module.exports = createFeisheng;
