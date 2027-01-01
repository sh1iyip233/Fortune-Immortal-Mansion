"use strict";
/*
 * 斗法台巅峰赛（天元会武）与竞猜。
 *
 * 覆盖协议：
 *   CSGvgDouFaPeakArenaRegisterReq / QueryConfigReq / QueryFightInfoReq /
 *   QueryFightRecordReq / QuerySpecialFightRecordReq / QueryRewardReq /
 *   GetRewardReq / GetWinServerRewardReq / GetSwissRoundRankReq /
 *   GetStage8RankReq / SetBattleCryReq / QueryBattleCryV2Req
 *   CSPeakArenaQueryGuessInfoReq / QueryAllGuessInfoReq / BettingReq /
 *   CancelBettingReq / GetGuessRankListReq
 *
 * 报名名单、竞猜下注与奖励领取记录落在 world_state.json 的 peakArena 区，
 * 这样本机多账号可以互相作为对手并共用竞猜池；单角色数据在保存时同步落档。
 */

function createPeakArena(api, C) {
  const store = api.store;

  const BET_ITEM_ID = 131; // 斗法悬赏令
  const STAGE_ORDER = [1000, 64, 8, 4, 2];
  const BOT_DEFS = [
    { roleId: 9800001, name: "天元·青玄", combat: 60, winCount: 4, killScore: 4200, serverId: 2 },
    { roleId: 9800002, name: "天元·白露", combat: 55, winCount: 3, killScore: 3600, serverId: 1 },
    { roleId: 9800003, name: "天元·赤霄", combat: 50, winCount: 3, killScore: 3100, serverId: 2 },
    { roleId: 9800004, name: "天元·紫霞", combat: 45, winCount: 2, killScore: 2600, serverId: 1 },
    { roleId: 9800005, name: "天元·流云", combat: 40, winCount: 2, killScore: 2100, serverId: 2 },
    { roleId: 9800006, name: "天元·惊鸿", combat: 35, winCount: 1, killScore: 1600, serverId: 1 },
    { roleId: 9800007, name: "天元·苍梧", combat: 30, winCount: 1, killScore: 1100, serverId: 2 },
    { roleId: 9800008, name: "天元·素问", combat: 25, winCount: 0, killScore: 600, serverId: 1 }
  ];

  function peakWorld() {
    const w = C.world.data();
    if (!w.peakArena || typeof w.peakArena !== "object") w.peakArena = { cfgs: {} };
    if (!w.peakArena.cfgs || typeof w.peakArena.cfgs !== "object") w.peakArena.cfgs = {};
    return w.peakArena;
  }

  function defaultCfgId() {
    const rows = C.table("gvg_doufa_tbgvgdoufa").filter(function (r) { return C.num(r.doufa_type) === 3; });
    const preferred = rows.find(function (r) { return C.num(r.id) === 500002; }) || rows[0];
    return preferred ? C.num(preferred.id, 500002) : 500002;
  }

  function cfgIdOf(body) {
    return C.num(body && body.CfgId) || defaultCfgId();
  }

  function ensureCfg(cfgId) {
    const key = String(C.num(cfgId) || defaultCfgId());
    const cfgs = peakWorld().cfgs;
    let changed = false;
    if (!cfgs[key] || typeof cfgs[key] !== "object") { cfgs[key] = {}; changed = true; }
    const cfg = cfgs[key];
    if (C.num(cfg.id) !== C.num(key)) { cfg.id = C.num(key); changed = true; }
    if (!cfg.registered || typeof cfg.registered !== "object") { cfg.registered = {}; changed = true; }
    if (!cfg.claims || typeof cfg.claims !== "object") { cfg.claims = {}; changed = true; }
    if (!cfg.battleCries || typeof cfg.battleCries !== "object") { cfg.battleCries = {}; changed = true; }
    if (!cfg.records || typeof cfg.records !== "object") { cfg.records = {}; changed = true; }
    if (!cfg.guesses || typeof cfg.guesses !== "object") { cfg.guesses = {}; changed = true; }
    const g = cfg.guesses;
    if (!g.betsByRound || typeof g.betsByRound !== "object") { g.betsByRound = {}; changed = true; }
    if (!g.wagers || typeof g.wagers !== "object") { g.wagers = {}; changed = true; }
    if (!Array.isArray(g.history)) { g.history = []; changed = true; }
    if (!g.current || typeof g.current !== "object") { g.current = null; changed = true; }
    if (!g.settlements || typeof g.settlements !== "object") { g.settlements = {}; changed = true; }
    if (!g.pendingRewards || typeof g.pendingRewards !== "object") { g.pendingRewards = {}; changed = true; }
    if (!cfg.stage || typeof cfg.stage !== "object") { cfg.stage = { StageType: 1000, Round: 1, Group: 1 }; changed = true; }
    if (!cfg.seededHistory) {
      cfg.seededHistory = true;
      changed = true;
      // 预置一轮已结束的竞猜记录，保证历史页签与竞猜榜有可展示的数据。
      g.history.unshift({
        StageType: 1000,
        Round: 0,
        Group: 1,
        fighterIds: [BOT_DEFS[0].roleId, BOT_DEFS[1].roleId],
        winnerRoleId: BOT_DEFS[0].roleId,
        endedAtMs: C.nowMs() - 3600 * 1000,
        resolved: true
      });
    }
    if (changed) C.saveWorld();
    return cfg;
  }

  function botSimple(def) {
    return C.placeholderSimple(def.roleId, def.name, {
      CombatScore: def.combat,
      ServerId: def.serverId,
      OrgServerId: def.serverId
    });
  }

  function registeredSimple(cfg, entry) {
    const real = C.realRoleEntry(entry.roleId);
    if (real && real.state) {
      const simple = C.roleSimpleOfState(real.state, false);
      if (!C.num(simple.CombatScore)) simple.CombatScore = C.num(entry.combat, 1);
      return simple;
    }
    return C.placeholderSimple(entry.roleId, entry.name || ("道友" + entry.roleId), {
      CombatScore: C.num(entry.combat, 1),
      ServerId: C.num(entry.serverId, 1) || 1,
      OrgServerId: C.num(entry.serverId, 1) || 1
    });
  }

  function ranking(cfg) {
    const list = [];
    const seen = {};
    Object.keys(cfg.registered || {}).forEach(function (rid) {
      const e = cfg.registered[rid] || {};
      if (!C.num(e.roleId)) return;
      seen[String(e.roleId)] = true;
      list.push({
        roleId: C.num(e.roleId),
        RoleSimple: registeredSimple(cfg, e),
        WinCount: C.num(e.winCount, 0),
        KillScore: C.num(e.killScore, 0),
        LoseCount: C.num(e.loseCount, 0),
        LikeCnt: C.num(e.likeCount, 0),
        Combat: C.num(e.combat, 1),
        IsBot: false
      });
    });
    BOT_DEFS.forEach(function (b) {
      if (seen[String(b.roleId)]) return;
      list.push({
        roleId: b.roleId,
        RoleSimple: botSimple(b),
        WinCount: b.winCount,
        KillScore: b.killScore,
        LoseCount: Math.max(0, 1),
        LikeCnt: 0,
        Combat: b.combat,
        IsBot: true
      });
    });
    list.sort(function (a, b) {
      return (b.WinCount - a.WinCount) || (b.KillScore - a.KillScore) ||
        (b.Combat - a.Combat) || (a.roleId - b.roleId);
    });
    list.forEach(function (x, i) { x.Rank = i + 1; });
    return list;
  }

  function rankInfoOf(entry) {
    if (!entry) return null;
    return {
      RoleSimple: entry.RoleSimple,
      WinCount: entry.WinCount,
      KillScore: entry.KillScore,
      Rank: entry.Rank,
      LikeCnt: entry.LikeCnt,
      LoseCount: entry.LoseCount
    };
  }

  function fighterInfoOf(entry) {
    if (!entry) return null;
    return {
      RoleSimple: entry.RoleSimple,
      WinCount: entry.WinCount,
      KillScore: entry.KillScore,
      Rank: entry.Rank,
      LoseCount: entry.LoseCount
    };
  }

  function stageRows() {
    const rows = C.table("gvg_peak_stage_tbgvgpeakstage");
    const g0 = rows.filter(function (r) { return C.num(r.group) === 0; });
    return (g0.length ? g0 : rows).slice().sort(function (a, b) {
      const ia = STAGE_ORDER.indexOf(C.num(a.type));
      const ib = STAGE_ORDER.indexOf(C.num(b.type));
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
  }

  function stageRowFor(stageType) {
    const rows = stageRows();
    const st = C.num(stageType);
    if (st > 0) {
      const hit = rows.find(function (r) { return C.num(r.type) === st; });
      if (hit) return hit;
    }
    return rows[0] || null;
  }

  function stageTimeRows() {
    return C.table("gvg_peak_stage_time_tbgvgpeakstagetime").slice().sort(function (a, b) {
      return (C.num(a.day) - C.num(b.day)) || (C.num(a.time) - C.num(b.time));
    });
  }

  function rankRewardRows() {
    return C.table("peak_rank_reward_tbpeakrankreward");
  }

  function stageRewardRows() {
    return C.table("peak_stage_reward_tbpeakstagereward");
  }

  function currentStage(cfg) {
    return {
      StageType: C.num(cfg.stage && cfg.stage.StageType, 1000) || 1000,
      Round: C.num(cfg.stage && cfg.stage.Round, 1) || 1,
      Group: C.num(cfg.stage && cfg.stage.Group, 1) || 1
    };
  }

  function ensureRecordForRole(cfg, cfgId, s) {
    const rid = C.roleIdOf(s);
    const st = currentStage(cfg);
    const roundKey = st.StageType + ":" + st.Round;
    if (!Array.isArray(cfg.records[String(rid)])) cfg.records[String(rid)] = [];
    const existing = cfg.records[String(rid)].some(function (r) {
      return C.num(r.StageType) === st.StageType && C.num(r.Round) === st.Round;
    });
    if (existing) return;
    const reg = cfg.registered[String(rid)] || {
      roleId: rid, name: s.player.name || "道友", serverId: C.serverIdOf(s),
      combat: C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1, 1), winCount: 0, killScore: 0, loseCount: 0
    };
    const ranked = ranking(cfg);
    const selfEntry = ranked.find(function (x) { return x.roleId === rid; }) || null;
    const opponent = ranked.find(function (x) { return x.roleId !== rid && x.IsBot; }) ||
      ranked.find(function (x) { return x.roleId !== rid; }) || null;
    const selfSimple = selfEntry ? selfEntry.RoleSimple : C.roleSimple(s);
    const oppSimple = opponent ? opponent.RoleSimple : C.placeholderSimple(9800099, "轮空对手", { CombatScore: 1 });
    const selfCombat = C.num(selfEntry ? selfEntry.Combat : reg.combat, 1) || 1;
    const oppCombat = C.num(opponent ? opponent.Combat : 1, 1) || 1;
    const win = selfCombat >= oppCombat;
    const killScore = win ? selfCombat : Math.floor(selfCombat / 2);
    const rec = {
      StageType: st.StageType,
      Round: st.Round,
      RoleSimple: [selfSimple, oppSimple],
      Records: [{
        Win: win ? 1 : 0,
        Lose: win ? 0 : 1,
        WinScore: win ? selfCombat : oppCombat,
        LoseScore: win ? oppCombat : selfCombat,
        BattleUrl: ["local://peakarena/" + cfgId + "/" + roundKey + "/" + rid]
      }],
      Summarys: []
    };
    cfg.records[String(rid)].push(rec);
    if (cfg.registered[String(rid)]) {
      const r = cfg.registered[String(rid)];
      r.winCount = C.num(r.winCount, 0) + (win ? 1 : 0);
      r.loseCount = C.num(r.loseCount, 0) + (win ? 0 : 1);
      r.killScore = C.num(r.killScore, 0) + killScore;
    }
    if (opponent && !opponent.IsBot && cfg.registered[String(opponent.roleId)]) {
      const opp = cfg.registered[String(opponent.roleId)];
      opp.winCount = C.num(opp.winCount, 0) + (win ? 0 : 1);
      opp.loseCount = C.num(opp.loseCount, 0) + (win ? 1 : 0);
      opp.killScore = C.num(opp.killScore, 0) + Math.floor(oppCombat / 2);
    }
    if (typeof settleIfRoundChanged === "function") settleIfRoundChanged(cfg, cfgId);
    C.saveWorld();
  }

  // ---- 竞猜 ----

  function roundKeyOf(st) {
    return st.StageType + ":" + st.Round + ":" + st.Group;
  }

  function guessOddsFor(cfg, roundInfo, winnerRoleId, totalPool, winnerPool) {
    const stCfg = stageRowFor(roundInfo && roundInfo.StageType) || {};
    const cfgRow = C.table("gvg_doufa_tbgvgdoufa").find(function (r) { return C.num(r.id) === C.num(cfg && cfg.id); }) || null;
    const rows = [stCfg, cfgRow, roundInfo || {}];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row) continue;
      for (let k = 0; k < 3; k++) {
        const field = ["guess_odds", "odds", "win_rate"][k];
        const v = C.num(row[field], 0);
        if (v > 0) return v;
      }
    }
    if (winnerPool > 0 && totalPool > winnerPool) {
      return Math.max(2, Math.min(10, Math.floor(totalPool / winnerPool)));
    }
    return 2;
  }

  function findDecidedWinnerFromRecords(cfg, cur) {
    if (!cur || !Array.isArray(cur.fighterIds) || cur.fighterIds.length < 2) return 0;
    const ids = cur.fighterIds.map(C.num).filter(function (n) { return n > 0; });
    for (let i = 0; i < ids.length; i++) {
      const fid = ids[i];
      const recs = Array.isArray(cfg.records[String(fid)]) ? cfg.records[String(fid)] : [];
      const hit = recs.filter(function (r) {
        return C.num(r.StageType) === C.num(cur.StageType) && C.num(r.Round) === C.num(cur.Round);
      }).slice(-1)[0];
      if (!hit) continue;
      const rs = Array.isArray(hit.RoleSimple) ? hit.RoleSimple : [];
      const selfId = C.num((rs[0] || {}).RoleId, fid) || fid;
      const oppId = C.num((rs[1] || {}).RoleId);
      if (!(oppId > 0) || oppId === selfId || ids.indexOf(oppId) < 0) continue;
      const row = (Array.isArray(hit.Records) ? hit.Records : [])[0] || {};
      if (C.num(row.Win) === 1) return selfId;
      if (C.num(row.Lose) === 1) return oppId;
    }
    return 0;
  }

  function pickWinnerByRanking(cfg, cur) {
    const ids = (cur && Array.isArray(cur.fighterIds) ? cur.fighterIds : []).map(C.num).filter(function (n) { return n > 0; });
    if (!ids.length) return 0;
    const ranked = ranking(cfg);
    const entries = ids.map(function (fid) {
      return ranked.find(function (x) { return x.roleId === fid; }) || { roleId: fid, WinCount: 0, KillScore: 0, Combat: 1, Rank: 9999 };
    });
    entries.sort(function (a, b) {
      return (b.WinCount - a.WinCount) || (b.KillScore - a.KillScore) || (b.Combat - a.Combat) || (a.roleId - b.roleId);
    });
    return C.num(entries[0] && entries[0].roleId) || ids[0];
  }

  function settleGuessRound(cfg, cfgId, opts) {
    const g = cfg.guesses;
    const cur = g.current;
    if (!cur || typeof cur !== "object") return null;
    const key = cur.roundKey || roundKeyOf(cur);
    if (!g.settlements || typeof g.settlements !== "object") g.settlements = {};
    if (cur.resolved && g.settlements[key]) return g.settlements[key];
    const fids = (Array.isArray(cur.fighterIds) ? cur.fighterIds : []).map(C.num).filter(function (n) { return n > 0; });
    if (fids.length < 2) return null;
    const forced = C.num(opts && opts.forceWinnerRoleId);
    let winner = fids.indexOf(forced) >= 0 ? forced : findDecidedWinnerFromRecords(cfg, cur);
    if (!(winner > 0)) winner = pickWinnerByRanking(cfg, cur);
    if (!(winner > 0)) return null;
    const bets = (g.betsByRound && g.betsByRound[key]) || {};
    let totalPool = 0;
    Object.keys(bets).forEach(function (k) { totalPool += C.num(bets[k]); });
    const winnerPool = C.num(bets[String(winner)]);
    const odds = guessOddsFor(cfg, cur, winner, totalPool, winnerPool);
    const payouts = {};
    Object.keys(g.wagers || {}).forEach(function (ridStr) {
      const rec = g.wagers[ridStr] && g.wagers[ridStr][key];
      const stake = rec ? C.num(rec[String(winner)]) : 0;
      if (stake > 0) payouts[ridStr] = Math.max(1, Math.floor(stake * odds));
    });
    const now = C.nowMs();
    const settlement = {
      roundKey: key,
      StageType: C.num(cur.StageType, 1000) || 1000,
      Round: C.num(cur.Round, 1) || 1,
      Group: C.num(cur.Group, 1) || 1,
      fighterIds: fids,
      winnerRoleId: winner,
      odds: odds,
      totalPool: totalPool,
      winnerPool: winnerPool,
      payouts: payouts,
      credited: {},
      resolvedAtMs: now
    };
    g.settlements[key] = settlement;
    if (!g.pendingRewards || typeof g.pendingRewards !== "object") g.pendingRewards = {};
    Object.keys(payouts).forEach(function (ridStr) {
      if (!g.pendingRewards[ridStr] || typeof g.pendingRewards[ridStr] !== "object") g.pendingRewards[ridStr] = {};
      if (!g.pendingRewards[ridStr][key]) {
        g.pendingRewards[ridStr][key] = {
          roundKey: key,
          amount: payouts[ridStr],
          itemId: BET_ITEM_ID,
          odds: odds,
          credited: false
        };
      }
    });
    cur.resolved = true;
    cur.winnerRoleId = winner;
    cur.resolvedAtMs = now;
    cur.odds = odds;
    if (!Array.isArray(g.history)) g.history = [];
    const histRec = {
      roundKey: key,
      StageType: settlement.StageType,
      Round: settlement.Round,
      Group: settlement.Group,
      fighterIds: fids,
      winnerRoleId: winner,
      endedAtMs: now,
      resolved: true,
      odds: odds,
      totalBets: totalPool,
      winnerBets: winnerPool
    };
    const idx = g.history.findIndex(function (h) { return h && h.roundKey === key; });
    if (idx >= 0) g.history[idx] = Object.assign({}, g.history[idx], histRec);
    else g.history.unshift(histRec);
    if (g.history.length > 100) g.history = g.history.slice(0, 100);
    C.saveWorld();
    return settlement;
  }

  function settleIfRoundChanged(cfg, cfgId) {
    const g = cfg.guesses;
    const cur = g && g.current;
    if (!cur || typeof cur !== "object") return null;
    const st = currentStage(cfg);
    const key = roundKeyOf(st);
    if (cur.roundKey && cur.roundKey !== key && !cur.resolved) {
      return settleGuessRound(cfg, cfgId, {});
    }
    return null;
  }

  function flushPendingGuessRewards(cfg, s) {
    const g = cfg.guesses;
    if (!g || !g.pendingRewards || typeof g.pendingRewards !== "object") return [];
    const rid = String(C.roleIdOf(s));
    const map = g.pendingRewards[rid];
    if (!map || typeof map !== "object") return [];
    const granted = [];
    let changed = false;
    Object.keys(map).forEach(function (key) {
      const p = map[key];
      if (!p || p.credited) return;
      const amount = C.num(p.amount);
      if (!(amount > 0)) { p.credited = true; changed = true; return; }
      const itemId = C.num(p.itemId, BET_ITEM_ID) || BET_ITEM_ID;
      C.grantItems(s, [{ ItemId: itemId, ItemNum: amount }]).forEach(function (it) { granted.push(it); });
      p.credited = true;
      p.creditedAtMs = C.nowMs();
      const st = g.settlements && g.settlements[key];
      if (st) {
        st.credited = st.credited || {};
        st.credited[rid] = amount;
      }
      changed = true;
    });
    if (changed) {
      C.saveWorld();
      if (granted.length) C.save(s);
    }
    return granted;
  }

  function ensureCurrentGuess(cfg, s) {
    if (typeof settleIfRoundChanged === "function") settleIfRoundChanged(cfg, cfg.id);
    const st = currentStage(cfg);
    const key = roundKeyOf(st);
    const g = cfg.guesses;
    if (g.current && g.current.roundKey === key && Array.isArray(g.current.fighterIds) && g.current.fighterIds.length >= 2) {
      return g.current;
    }
    const ranked = ranking(cfg);
    let fighters = ranked.slice(0, 2).map(function (x) { return x.roleId; });
    const rid = C.roleIdOf(s);
    if (fighters[0] !== rid && fighters[1] !== rid && cfg.registered[String(rid)]) {
      // 已报名的玩家若不在前二，也放入竞猜对阵中以保证本地可体验。
      fighters = [fighters[0], rid];
    }
    if (fighters.length < 2) fighters = [BOT_DEFS[0].roleId, BOT_DEFS[1].roleId];
    g.current = {
      roundKey: key,
      StageType: st.StageType,
      Round: st.Round,
      Group: st.Group,
      fighterIds: fighters,
      winnerRoleId: 0,
      resolved: false,
      createdAtMs: C.nowMs()
    };
    if (!g.betsByRound[key] || typeof g.betsByRound[key] !== "object") g.betsByRound[key] = {};
    C.saveWorld();
    return g.current;
  }

  function ensureWagersForRole(cfg, roleId) {
    const g = cfg.guesses;
    const rid = String(roleId);
    if (!g.wagers[rid] || typeof g.wagers[rid] !== "object") g.wagers[rid] = {};
    return g.wagers[rid];
  }

  function totalBetsOn(cfg, key, targetRoleId) {
    const bets = cfg.guesses.betsByRound[key] || {};
    return C.num(bets[String(targetRoleId)]);
  }

  function selfBetsOn(cfg, roleId, key, targetRoleId) {
    const w = cfg.guesses.wagers[String(roleId)];
    const rec = w && w[key];
    return rec ? C.num(rec[String(targetRoleId)]) : 0;
  }

  function guessInfoFor(cfg, s, fighterIds, roundInfo, resolved) {
    const g = cfg.guesses;
    const key = roundKeyOf(roundInfo);
    const ranked = ranking(cfg);
    const rid = C.roleIdOf(s);
    const battle = (fighterIds || []).map(function (fid) {
      const entry = ranked.find(function (x) { return x.roleId === fid; });
      let simple;
      if (entry) simple = entry.RoleSimple;
      else if (cfg.registered[String(fid)]) simple = registeredSimple(cfg, cfg.registered[String(fid)]);
      else {
        const bot = BOT_DEFS.find(function (b) { return b.roleId === fid; });
        simple = bot ? botSimple(bot) : C.realRoleSimple(fid);
      }
      const selfBet = selfBetsOn(cfg, rid, key, fid);
      const isWinner = resolved && C.num(roundInfo.winnerRoleId) === C.num(fid);
      const settlement = g.settlements && g.settlements[key];
      let winnings = 0;
      if (isWinner && selfBet > 0) {
        if (settlement && settlement.payouts && settlement.payouts[String(rid)] !== undefined) {
          winnings = C.num(settlement.payouts[String(rid)]);
        } else {
          winnings = selfBet * Math.max(2, C.num(settlement && settlement.odds, 2));
        }
      }
      return {
        RoleSimple: simple,
        SwissRoundRank: entry ? entry.Rank : 0,
        Bets: totalBetsOn(cfg, key, fid),
        WinCount: entry ? entry.WinCount : 0,
        SelfBets: selfBet,
        Winnings: winnings
      };
    });
    return {
      StageType: C.num(roundInfo.StageType, 1000) || 1000,
      Round: C.num(roundInfo.Round, 1) || 1,
      Group: C.num(roundInfo.Group, 1) || 1,
      Battle: battle
    };
  }

  function currentGuessInfo(cfg, s) {
    const cur = ensureCurrentGuess(cfg, s);
    return guessInfoFor(cfg, s, cur.fighterIds, cur, !!cur.resolved);
  }

  function historyGuessInfoFor(cfg, s, rec) {
    return guessInfoFor(cfg, s, rec.fighterIds || [], rec, true);
  }

  // ---- 奖励 ----

  function claimState(cfg, roleId) {
    const rid = String(roleId);
    if (!cfg.claims[rid] || typeof cfg.claims[rid] !== "object") {
      cfg.claims[rid] = { ids: {}, winServer: false };
    }
    if (!cfg.claims[rid].ids || typeof cfg.claims[rid].ids !== "object") cfg.claims[rid].ids = {};
    return cfg.claims[rid];
  }

  function participantStats(cfg, roleId) {
    const ranked = ranking(cfg);
    const entry = ranked.find(function (x) { return x.roleId === C.num(roleId); }) || null;
    return {
      entry: entry,
      WinCount: entry ? entry.WinCount : 0,
      KillScore: entry ? entry.KillScore : 0,
      Rank: entry ? entry.Rank : 0,
      LoseCount: entry ? entry.LoseCount : 0
    };
  }

  function eligibleRows(cfgId, roleId, cfg, stageType) {
    const stCfg = stageRowFor(stageType) || {};
    const rewardGroup = C.num(stCfg.stage_reward_group);
    const killGroup = C.num(stCfg.kill_reward_group);
    const rankGroup = C.num(stCfg.rank_reward_group);
    const stats = participantStats(cfg, roleId);
    const srows = stageRewardRows();
    const rrows = rankRewardRows();
    const winEligible = srows.filter(function (r) {
      return C.num(r.group) === rewardGroup && C.num(r.type) === 1 && stats.WinCount >= C.num(r.param);
    });
    const killEligible = srows.filter(function (r) {
      return (C.num(r.group) === killGroup || (C.num(r.type) === 2 && killGroup > 0 && C.num(r.group) === killGroup)) &&
        stats.KillScore >= C.num(r.param);
    });
    const rankEligible = rrows.filter(function (r) {
      if (C.num(r.group) !== rankGroup) return false;
      const range = Array.isArray(r.rank) ? r.rank : [0, 0];
      return stats.Rank > 0 && stats.Rank >= C.num(range[0], 0) && stats.Rank <= C.num(range[1], 0);
    });
    return {
      stats: stats,
      rewardGroup: rewardGroup,
      killGroup: killGroup,
      rankGroup: rankGroup,
      winEligible: winEligible,
      killEligible: killEligible,
      rankEligible: rankEligible,
      rankRow: rankEligible[0] || null
    };
  }

  function rewardStateFor(cfgId, roleId, cfg, stageType) {
    const el = eligibleRows(cfgId, roleId, cfg, stageType);
    const claims = claimState(cfg, roleId);
    const order = { StageReward: 1, KillReward: 2, RankReward: 3 };
    const stageIds = el.winEligible.map(function (r) { return C.num(r.id); });
    const rankIds = el.rankEligible.map(function (r) { return C.num(r.id); });
    const claimedStage = stageIds.filter(function (id) { return claims.ids["stage:" + id]; });
    const claimedKill = el.killEligible.map(function (r) { return C.num(r.id); })
      .filter(function (id) { return claims.ids["kill:" + id]; });
    const claimedRank = rankIds.filter(function (id) { return claims.ids["rank:" + id]; });
    return {
      StageType: C.num(stageType),
      WinCount: el.stats.WinCount,
      KillScore: el.stats.KillScore,
      Rank: el.stats.Rank,
      WinCountReward: claimedStage.length,
      KillScoreReward: claimedKill.length,
      RankReward: claimedRank.length,
      StageRewardConfigIds: stageIds,
      RankRewardConfigIds: rankIds,
      _order: order
    };
  }

  function rewardStates(cfgId, roleId, cfg) {
    return stageRows().map(function (r) {
      return rewardStateFor(cfgId, roleId, cfg, C.num(r.type));
    });
  }

  function winningServerId() {
    const totals = C.serverTotals();
    const a = totals.byServer[1] || {};
    const b = totals.byServer[2] || {};
    return C.num(a.totalScore) >= C.num(b.totalScore) ? 1 : 2;
  }

  function serverWinRewardPairs() {
    const rows = rankRewardRows();
    const withServer = rows.find(function (r) { return Array.isArray(r.server_reward) && r.server_reward.length > 0; });
    if (withServer) return C.pairsToItems(withServer.server_reward);
    const fallback = rows[0];
    return fallback ? C.pairsToItems(fallback.reward) : [];
  }

  function claimReward(cfg, roleId, body, stageType) {
    const group = C.num(body && body.RewardGroup);
    const configId = C.num(body && body.ConfigId);
    const el = eligibleRows(cfg.cfgId, roleId, cfg, stageType);
    const claims = claimState(cfg, roleId);
    let pool = [];
    if (group === 1) pool = el.winEligible.map(function (r) { return { kind: "stage", row: r }; });
    else if (group === 2) pool = el.killEligible.map(function (r) { return { kind: "kill", row: r }; });
    else if (group === 3) pool = el.rankEligible.map(function (r) { return { kind: "rank", row: r }; });
    else {
      pool = el.winEligible.map(function (r) { return { kind: "stage", row: r }; })
        .concat(el.killEligible.map(function (r) { return { kind: "kill", row: r }; }))
        .concat(el.rankEligible.map(function (r) { return { kind: "rank", row: r }; }));
    }
    let picked = null;
    if (configId > 0) {
      picked = pool.find(function (p) { return C.num(p.row.id) === configId; }) || null;
    } else {
      picked = pool.find(function (p) { return !claims.ids[p.kind + ":" + C.num(p.row.id)]; }) || null;
    }
    if (!picked) return [];
    const claimKey = picked.kind + ":" + C.num(picked.row.id);
    if (claims.ids[claimKey]) return [];
    claims.ids[claimKey] = true;
    const raw = picked.kind === "rank" ? picked.row.reward : picked.row.reward;
    return C.grantItems(store.get(), raw);
  }

  // ---- handlers ----

  const handlers = {
    CSGvgDouFaPeakArenaRegisterReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const rid = C.roleIdOf(s);
      const query = !!(body && body.Query);
      if (!query) {
        if (!cfg.registered[String(rid)]) {
          cfg.registered[String(rid)] = {
            roleId: rid,
            name: s.player.name || "道友",
            serverId: C.serverIdOf(s),
            combat: Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1, 1)),
            winCount: 0,
            killScore: 0,
            loseCount: 0,
            registeredAtMs: C.nowMs()
          };
          C.saveWorld();
        }
        ensureRecordForRole(cfg, cfgId, s);
        C.save(s);
      }
      const ranked = ranking(cfg);
      const self = ranked.find(function (x) { return x.roleId === rid; });
      let curRank = self && cfg.registered[String(rid)] ? self.Rank : 0;
      if (query && !cfg.registered[String(rid)]) curRank = 0;
      return [C.buildResponse("SCGvgDouFaPeakArenaReigisterResp", {
        CfgId: cfgId,
        CurrentRank: curRank,
        TotalCount: ranked.length
      })];
    },

    CSGvgDouFaPeakArenaQueryConfigReq: function (ctx, body) {
      const cfgId = cfgIdOf(body);
      const nowMs = C.nowMs();
      const nowSec = Math.floor(nowMs / 1000);
      const prepareMs = nowMs - 2 * 3600 * 1000;
      const pkBeginMs = nowMs - 3600 * 1000;
      const showBeginMs = nowMs + 6 * 3600 * 1000;
      const endMs = showBeginMs + 3600 * 1000;
      const groupSettings = stageRows().map(function (r) {
        const type = C.num(r.type);
        return {
          StageType: type,
          GroupCount: type === 1000 ? 1 : Math.max(2, Math.min(16, type || 1)),
          BoN: C.num(r.battle_count, 1) || 1,
          FinalBoN: C.num(r.final_battle_count, 1) || 1,
          StageRewardGroup: C.num(r.stage_reward_group),
          KillRewardGroup: C.num(r.kill_reward_group),
          RankRewardGroup: C.num(r.rank_reward_group)
        };
      });
      const timeSettings = stageTimeRows().map(function (r, i) {
        const fightSec = nowSec + (C.num(r.round, 1) - 1) * 300 + (C.num(r.day, 0) === 0 ? 0 : 300);
        return {
          StageType: C.num(r.type),
          Round: C.num(r.round, 1) || 1,
          GroupingSeconds: fightSec - 60,
          FightingSeconds: fightSec,
          BattleIndex: C.num(r.battleIndex, 1) || 1
        };
      });
      return [C.buildResponse("SCGvgDouFaPeakArenaQueryConfigResp", {
        CfgId: cfgId,
        Config: {
          CfgId: cfgId,
          PrepareSeconds: prepareMs,
          PkBeginSeconds: pkBeginMs,
          ShowBeginSeconds: showBeginMs,
          EndSeconds: endMs,
          GroupSettings: groupSettings,
          TimeSettings: timeSettings,
          FightSeconds: 300
        }
      })];
    },

    CSGvgDouFaPeakArenaQueryFightInfoReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const rid = C.roleIdOf(s);
      const ranked = ranking(cfg);
      const selfEntry = ranked.find(function (x) { return x.roleId === rid; }) || null;
      let oppEntry = null;
      if (selfEntry) {
        const idx = ranked.indexOf(selfEntry);
        oppEntry = ranked[idx === 0 ? 1 : idx - 1] || ranked.find(function (x) { return x.roleId !== rid; }) || null;
      } else {
        oppEntry = ranked[0] || null;
      }
      const st = currentStage(cfg);
      return [C.buildResponse("SCGvgDouFaPeakArenaQueryFightInfoResp", {
        StageType: st.StageType,
        Round: st.Round,
        Group: st.Group,
        IsTaoTai: st.StageType === 2,
        SelfInfo: selfEntry ? fighterInfoOf(selfEntry) : {
          RoleSimple: C.roleSimple(s), WinCount: 0, KillScore: 0, Rank: 0, LoseCount: 0
        },
        DuiShouInfo: oppEntry ? fighterInfoOf(oppEntry) : {
          RoleSimple: C.placeholderSimple(0, "轮空", { CombatScore: 1 }),
          WinCount: 0, KillScore: 0, Rank: 0, LoseCount: 0
        },
        CfgId: cfgId
      })];
    },

    CSGvgDouFaPeakArenaGetSwissRoundRankReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const minRank = Math.max(1, C.num(body && body.MinRank, 1) || 1);
      const count = Math.max(1, Math.min(200, C.num(body && body.Count, 50) || 50));
      const ranked = ranking(cfg);
      const rid = C.roleIdOf(s);
      const selfEntry = ranked.find(function (x) { return x.roleId === rid; }) || null;
      return [C.buildResponse("SCGvgDouFaPeakArenaGetSiwssRoundRankResp", {
        CfgId: cfgId,
        MinRank: minRank,
        Count: count,
        Infos: ranked.slice(minRank - 1, minRank - 1 + count).map(rankInfoOf),
        SelfRank: selfEntry ? rankInfoOf(selfEntry) : {
          RoleSimple: C.roleSimple(s), WinCount: 0, KillScore: 0, Rank: 0, LikeCnt: 0, LoseCount: 0
        }
      })];
    },

    CSGvgDouFaPeakArenaGetStage8RankReq: function (ctx, body) {
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      return [C.buildResponse("SCGvgDouFaPeakArenaGetStage8RankResp", {
        CfgId: cfgId,
        Infos: ranking(cfg).slice(0, 8).map(rankInfoOf)
      })];
    },

    CSGvgDouFaPeakArenaSetBattleCryReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const rid = C.roleIdOf(s);
      const cry = String((body && body.BattleCry) || "").slice(0, 60);
      cfg.battleCries[String(rid)] = cry;
      C.saveWorld();
      return [C.buildResponse("SCGvgDouFaPeakArenaSetBattleCryResp", {
        CfgId: cfgId,
        BattleCry: cry
      })];
    },

    CSGvgDouFaPeakArenaQueryBattleCryV2Req: function (ctx, body) {
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const ids = Array.isArray(body && body.RoleIds) ? body.RoleIds.map(C.num) : [];
      const map = {};
      if (ids.length) {
        ids.forEach(function (rid) {
          if (cfg.battleCries[String(rid)] !== undefined) map[String(rid)] = String(cfg.battleCries[String(rid)]);
        });
      } else {
        Object.keys(cfg.battleCries).forEach(function (rid) {
          map[String(rid)] = String(cfg.battleCries[rid]);
        });
      }
      return [C.buildResponse("SCGvgDouFaPeakArenaQueryBattleCryV2Resp", {
        CfgId: cfgId,
        BattleCry: map
      })];
    },

    CSGvgDouFaPeakArenaQueryFightRecordReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const rid = C.num(body && body.RoleId) || C.roleIdOf(s);
      const records = (cfg.records[String(rid)] || []).slice();
      const stats = participantStats(cfg, rid);
      return [C.buildResponse("SCGvgDouFaPeakArenaQueryFightRecordResp", {
        CfgId: cfgId,
        RoleId: rid,
        Records: records,
        WinCount: stats.WinCount,
        KillScore: stats.KillScore,
        Rank: stats.Rank
      })];
    },

    CSGvgDouFaPeakArenaQuerySpecialFightRecordReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const rid = C.num(body && body.RoleId) || C.roleIdOf(s);
      const stageType = C.num(body && body.StageType);
      const round = C.num(body && body.Round);
      const all = cfg.records[String(rid)] || [];
      const records = all.filter(function (r) {
        if (stageType > 0 && C.num(r.StageType) !== stageType) return false;
        if (round > 0 && C.num(r.Round) !== round) return false;
        return true;
      });
      return [C.buildResponse("SCGvgDouFaPeakArenaQuerySpecialFightRecordResp", {
        CfgId: cfgId,
        RoleId: rid,
        Records: records,
        StageType: stageType,
        Round: round
      })];
    },

    CSGvgDouFaPeakArenaQueryRewardReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const rid = C.roleIdOf(s);
      const winServerId = winningServerId();
      const claims = claimState(cfg, rid);
      return [C.buildResponse("SCGvgDouFaPeakArenaQueryRewardResp", {
        CfgId: cfgId,
        RewardStates: rewardStates(cfgId, rid, cfg),
        WinServerReward: !!claims.winServer,
        WinServerId: winServerId
      })];
    },

    CSGvgDouFaPeakArenaGetRewardReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const rid = C.roleIdOf(s);
      const stageType = C.num(body && body.StageType) || currentStage(cfg).StageType;
      const granted = claimReward(cfg, rid, body, stageType);
      if (granted.length) C.saveWorld();
      C.save(s);
      const winServerId = winningServerId();
      const claims = claimState(cfg, rid);
      const out = [C.buildResponse("SCGvgDouFaPeakArenaGetRewardResp", {
        CfgId: cfgId,
        RewardList: granted,
        RewardStates: rewardStates(cfgId, rid, cfg),
        WinServerReward: !!claims.winServer,
        WinServerId: winServerId
      })];
      if (granted.length) C.pushItems(s, out);
      return out;
    },

    CSGvgDouFaPeakArenaGetWinServerRewardReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const rid = C.roleIdOf(s);
      const winServerId = winningServerId();
      const claims = claimState(cfg, rid);
      // 仅本配置已报名参赛且归属胜利服务器的角色可领服务器胜利奖
      const isParticipant = !!cfg.registered[String(rid)];
      const isWinningServer = C.serverIdOf(s) === winServerId;
      let granted = [];
      if (isParticipant && isWinningServer && !claims.winServer) {
        claims.winServer = true;
        granted = C.grantItems(s, serverWinRewardPairs());
        C.saveWorld();
        C.save(s);
      }
      const out = [C.buildResponse("SCGvgDouFaPeakArenaGetWinServerRewardResp", {
        CfgId: cfgId,
        RewardList: granted,
        WinServerReward: !!claims.winServer,
        WinServerId: winServerId
      })];
      if (granted.length) C.pushItems(s, out);
      return out;
    },

    // ---- 竞猜 / 押注 ----

    CSPeakArenaQueryGuessInfoReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const cur = ensureCurrentGuess(cfg, s);
      const settleNow = !!(body && (body.Next || body.Settle));
      if (settleNow && cur && !cur.resolved) {
        settleGuessRound(cfg, cfgId, { forceWinnerRoleId: C.num(body && body.WinnerRoleId) });
      }
      const info = currentGuessInfo(cfg, s);
      const granted = flushPendingGuessRewards(cfg, s);
      const out = [C.buildResponse("SCPeakArenaQueryGuessInfoResp", {
        CfgId: cfgId,
        GuessInfo: info
      })];
      if (granted.length) C.pushItems(s, out);
      return out;
    },

    CSPeakArenaQueryAllGuessInfoReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      settleIfRoundChanged(cfg, cfgId);
      const current = currentGuessInfo(cfg, s);
      const history = (cfg.guesses.history || []).map(function (rec) {
        return historyGuessInfoFor(cfg, s, rec);
      });
      const granted = flushPendingGuessRewards(cfg, s);
      const out = [C.buildResponse("SCPeakArenaQueryAllGuessInfoResp", {
        CfgId: cfgId,
        CurrentGuessInfos: [current],
        HistoryGuessInfos: history
      })];
      if (granted.length) C.pushItems(s, out);
      return out;
    },

    CSPeakArenaBettingReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const target = C.num(body && body.RoleID);
      const bets = C.num(body && body.Bets);
      const cur = ensureCurrentGuess(cfg, s);
      const key = cur.roundKey;
      const fighterIds = cur.fighterIds || [];
      let placed = false;
      if (!cur.resolved && target > 0 && bets > 0 && fighterIds.indexOf(target) >= 0) {
        if (C.consumeItem(s, BET_ITEM_ID, bets)) {
          const betMap = cfg.guesses.betsByRound[key] || (cfg.guesses.betsByRound[key] = {});
          betMap[String(target)] = C.num(betMap[String(target)], 0) + bets;
          const wagers = ensureWagersForRole(cfg, C.roleIdOf(s));
          if (!wagers[key] || typeof wagers[key] !== "object") wagers[key] = {};
          wagers[key][String(target)] = C.num(wagers[key][String(target)], 0) + bets;
          C.saveWorld();
          C.save(s);
          placed = true;
        }
      }
      const granted = flushPendingGuessRewards(cfg, s);
      const out = [C.buildResponse("SCPeakArenaBettingResp", {
        CfgId: cfgId,
        GuessInfo: currentGuessInfo(cfg, s)
      })];
      // 仅在真实扣费并记录下注成功或已结算派奖到账后推送背包
      if (placed || granted.length) C.pushItems(s, out);
      return out;
    },

    CSPeakArenaCancelBettingReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      const rid = C.roleIdOf(s);
      const target = C.num(body && body.RoleID);
      const cur = ensureCurrentGuess(cfg, s);
      const key = cur.roundKey;
      const wagers = cfg.guesses.wagers[String(rid)];
      const rec = wagers && wagers[key];
      const back = (!cur.resolved && rec) ? C.num(rec[String(target)]) : 0;
      if (back > 0) {
        delete rec[String(target)];
        const betMap = cfg.guesses.betsByRound[key] || {};
        betMap[String(target)] = Math.max(0, C.num(betMap[String(target)], 0) - back);
        C.grantItems(s, [{ ItemId: BET_ITEM_ID, ItemNum: back }]);
        C.saveWorld();
        C.save(s);
      }
      const granted = flushPendingGuessRewards(cfg, s);
      const out = [C.buildResponse("SCPeakArenaCancelBettingResp", {
        CfgId: cfgId,
        GuessInfo: currentGuessInfo(cfg, s)
      })];
      if (back > 0 || granted.length) C.pushItems(s, out);
      return out;
    },

    CSPeakArenaGetGuessRankListReq: function (ctx, body) {
      const s = store.get();
      const cfgId = cfgIdOf(body);
      const cfg = ensureCfg(cfgId);
      settleIfRoundChanged(cfg, cfgId);
      const minRank = Math.max(1, C.num(body && body.MinRank, 1) || 1);
      const count = Math.max(1, Math.min(200, C.num(body && body.Count, 50) || 50));
      const rid = C.roleIdOf(s);
      const ranked = ranking(cfg);
      const wagers = cfg.guesses.wagers || {};
      const betTotals = {};
      Object.keys(wagers).forEach(function (roleIdStr) {
        const roleWagers = wagers[roleIdStr] || {};
        let total = 0;
        Object.keys(roleWagers).forEach(function (roundKey) {
          const rec = roleWagers[roundKey] || {};
          Object.keys(rec).forEach(function (t) { total += C.num(rec[t]); });
        });
        if (total > 0 || C.num(roleIdStr) === rid) betTotals[roleIdStr] = total;
      });
      const seen = {};
      const rows = [];
      ranked.forEach(function (e) {
        const idStr = String(e.roleId);
        seen[idStr] = true;
        const bets = C.num(betTotals[idStr]);
        if (bets <= 0 && e.IsBot) return;
        rows.push({
          RoleSimple: e.RoleSimple,
          WinCount: e.WinCount,
          Bets: bets,
          Rank: 0,
          LikeCnt: e.LikeCnt
        });
      });
      Object.keys(betTotals).forEach(function (idStr) {
        if (seen[idStr]) return;
        const roleId = C.num(idStr);
        rows.push({
          RoleSimple: C.realRoleSimple(roleId),
          WinCount: 0,
          Bets: C.num(betTotals[idStr]),
          Rank: 0,
          LikeCnt: 0
        });
      });
      rows.sort(function (a, b) {
        return (C.num(b.Bets) - C.num(a.Bets)) || (C.num(b.WinCount) - C.num(a.WinCount)) ||
          (C.num(b.RoleSimple && b.RoleSimple.RoleId) - C.num(a.RoleSimple && a.RoleSimple.RoleId));
      });
      rows.forEach(function (x, i) { x.Rank = i + 1; });
      const selfRow = rows.find(function (x) { return C.num(x.RoleSimple && x.RoleSimple.RoleId) === rid; }) || {
        RoleSimple: C.roleSimple(s), WinCount: 0, Bets: C.num(betTotals[String(rid)]), Rank: rows.length + 1, LikeCnt: 0
      };
      const granted = flushPendingGuessRewards(cfg, s);
      const out = [C.buildResponse("SCPeakArenaGetGuessRankListResp", {
        CfgId: cfgId,
        MinRank: minRank,
        Count: count,
        Infos: rows.slice(minRank - 1, minRank - 1 + count),
        SelfRank: selfRow
      })];
      if (granted.length) C.pushItems(s, out);
      return out;
    }
  };

  function loginPushes(s) {
    const out = [];
    try {
      const cfgId = defaultCfgId();
      const cfg = ensureCfg(cfgId);
      const rid = C.roleIdOf(s);
      const winServerId = winningServerId();
      const claims = claimState(cfg, rid);
      out.push(C.buildResponse("SCGvgDouFaPeakArenaQueryRewardResp", {
        CfgId: cfgId,
        RewardStates: rewardStates(cfgId, rid, cfg),
        WinServerReward: !!claims.winServer,
        WinServerId: winServerId
      }));
      const cur = ensureCurrentGuess(cfg, s);
      out.push(C.buildResponse("SCPeakArenaQueryGuessInfoResp", {
        CfgId: cfgId,
        GuessInfo: guessInfoFor(cfg, s, cur.fighterIds, cur, !!cur.resolved)
      }));
    } catch (e) {
      console.warn("[cross_peak_arena] loginPushes failed:", e && e.message ? e.message : e);
    }
    return out;
  }

  return {
    handlers: handlers,
    loginPushes: loginPushes,
    settleGuessRound: function (cfgId, opts) {
      const id = C.num(cfgId) || defaultCfgId();
      return settleGuessRound(ensureCfg(id), id, opts || {});
    },
    flushPendingGuessRewards: function (s, cfgId) {
      const id = C.num(cfgId) || defaultCfgId();
      return flushPendingGuessRewards(ensureCfg(id), s);
    },
    responseNames: {
      CSGvgDouFaPeakArenaRegisterReq: "SCGvgDouFaPeakArenaReigisterResp",
      CSGvgDouFaPeakArenaGetSwissRoundRankReq: "SCGvgDouFaPeakArenaGetSiwssRoundRankResp"
    }
  };
}

module.exports = createPeakArena;
