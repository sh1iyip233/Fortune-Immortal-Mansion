"use strict";
/* 精卫 / 流星 / 冥霄 活动协议 */

module.exports = function createJingweiHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  // ---------------- 精卫 ----------------
  function jingweiState(s) {
    const nowSec = Math.floor(C.now() / 1000);
    const st = C.stateFor(s, "jingwei", function () {
      const cfg = C.firstRow("jingwei_tbjingweicfg") || {};
      return {
        actId: num(cfg.id, 4007) || 4007,
        cfgKey: num(cfg.key, 40071) || 40071,
        startTimeSec: nowSec,
        endTimeSec: nowSec + 7 * 86400,
        historyAttackCount: 0,
        todayRallyCount: 0,
        rewardIdList: [],
        itemReceiveCount: 0,
        summonItemReceiveCount: 0,
        monsters: [],
        processRewardIds: [],
        dayKey: C.dayKey()
      };
    });
    if (!Array.isArray(st.monsters)) st.monsters = [];
    if (!Array.isArray(st.rewardIdList)) st.rewardIdList = [];
    if (!Array.isArray(st.processRewardIds)) st.processRewardIds = [];
    if (st.dayKey !== C.dayKey()) {
      st.dayKey = C.dayKey();
      st.todayRallyCount = 0;
    }
    const nowS = Math.floor(C.now() / 1000);
    st.monsters = st.monsters.filter(function (m) { return num(m.EndTimeSec) > nowS; });
    return st;
  }

  function jingweiCfg(st) {
    const rows = C.table("jingwei_tbjingweicfg");
    return rows.find(function (r) { return num(r.key) === num(st.cfgKey); }) || rows.find(function (r) { return num(r.id) === num(st.actId); }) || rows[0] || null;
  }

  function jingweiInfoObj(s) {
    const st = jingweiState(s);
    const cfg = jingweiCfg(st);
    const ranked = C.rankedStates(function (x) { return jingweiState(x).historyAttackCount * 1000 + jingweiState(x).todayRallyCount; }, 20);
    return {
      ActId: num(st.actId, 4007),
      StartTimeSec: num(st.startTimeSec),
      EndTimeSec: num(st.endTimeSec),
      HistoryAttackCount: num(st.historyAttackCount),
      TodayRallyCount: num(st.todayRallyCount),
      RewardIdList: st.rewardIdList.map(num),
      RankList: ranked.map(function (x) { return C.roleSimple(x.state); }),
      ItemRecieveCount: num(st.itemReceiveCount),
      CfgId: cfg ? num(cfg.id) : 0,
      Monsters: st.monsters.map(function (m) {
        return { CfgId: num(m.CfgId), Point: m.Point || { X: 0, Y: 0, Vwid: 0 }, EndTimeSec: num(m.EndTimeSec) };
      }),
      SummonItemRecieveCount: num(st.summonItemReceiveCount)
    };
  }

  // ---------------- 流星 ----------------
  function meteoState(s) {
    const nowMs = C.now();
    const st = C.stateFor(s, "meteo", function () {
      return {
        versionId: "meteo-1",
        actStartTs: nowMs,
        involvedServerIds: [num(s.player.serverId, 1)],
        battleServerIds: [num(s.player.serverId, 1)],
        totalScore: 0,
        gainedRewardIds: [],
        roundIdx: 1,
        roundDetail: { TotalSoldierDead: 0, TotalKickCityCount: 0 },
        carryInfos: []
      };
    });
    if (!Array.isArray(st.involvedServerIds)) st.involvedServerIds = [1];
    if (!Array.isArray(st.battleServerIds)) st.battleServerIds = [1];
    if (!Array.isArray(st.gainedRewardIds)) st.gainedRewardIds = [];
    if (!st.roundDetail || typeof st.roundDetail !== "object") st.roundDetail = { TotalSoldierDead: 0, TotalKickCityCount: 0 };
    if (!Array.isArray(st.carryInfos)) st.carryInfos = [];
    return st;
  }

  // ---------------- 冥霄 ----------------
  function mingxiaoState(s) {
    const now = C.now();
    const st = C.stateFor(s, "mingxiao", function () {
      return {
        actId: 1,
        nextRefreshTimeMs: now + 7 * 86400 * 1000,
        posX: 20,
        posY: 20,
        weekChallengeCount: 0,
        weekHuntCount: 0,
        rewardedIdList: [],
        actRewarded: [],
        assistNodes: {}
      };
    });
    if (!Array.isArray(st.rewardedIdList)) st.rewardedIdList = [];
    if (!Array.isArray(st.actRewarded)) st.actRewarded = [];
    if (!st.assistNodes || typeof st.assistNodes !== "object") st.assistNodes = {};
    if (num(st.nextRefreshTimeMs) <= now) {
      st.nextRefreshTimeMs = now + 7 * 86400 * 1000;
      st.weekChallengeCount = 0;
      st.weekHuntCount = 0;
      st.rewardedIdList = [];
      st.actRewarded = [];
    }
    return st;
  }

  return {
    handlers: {
      // ================= 精卫 =================
      CSQueryJingweiActInfoReq: function () {
        const s = store.get();
        C.save(s);
        return [{ name: "SCQueryJingweiActInfoResp", obj: jingweiInfoObj(s) }];
      },

      CSGenJingweiNodeReq: function (ctx, body) {
        const s = store.get();
        const st = jingweiState(s);
        const cfg = jingweiCfg(st) || {};
        const b = body || {};
        const cfgItemId = num(cfg.zhaohuan_item, 88) || 88;
        const reqItemId = num(b.ItemId);
        const rejectResp = [{ name: "SCGenJingweiNodeResp", obj: { point: { X: 0, Y: 0, Vwid: 0 } } }];
        if (!(cfgItemId > 0)) return rejectResp;
        if (reqItemId > 0 && reqItemId !== cfgItemId) return rejectResp;
        if (reqItemId > 0) {
          const itemRows = C.table("item_tbitems");
          if (itemRows.length && !itemRows.some(function (r) { return num(r.id) === reqItemId; })) {
            return rejectResp;
          }
        }
        if (!C.consumeItem(s, cfgItemId, 1)) return rejectResp;
        st.summonItemReceiveCount = num(st.summonItemReceiveCount) + 1;
        const nowSec = Math.floor(C.now() / 1000);
        const idx = st.monsters.length;
        const point = { X: 18 + (idx % 8), Y: 18 + Math.floor(idx / 8), Vwid: num(s.player.roleId) };
        st.monsters.push({
          CfgId: num(cfg.zhaohuan_boss, 30001) || 30001,
          Point: point,
          EndTimeSec: nowSec + 3600
        });
        if (st.monsters.length > 10) st.monsters = st.monsters.slice(-10);
        C.save(s);
        return [{ name: "SCGenJingweiNodeResp", obj: { point: point } }];
      },

      CSGetJingweiProcessRewardReq: function (ctx, body) {
        const s = store.get();
        const st = jingweiState(s);
        const b = body || {};
        const rows = C.table("jingwei_tbjingweireward");
        const reqRewardId = num(b.RewardId);
        const out = [];
        let items = [];
        // 需要存在有效召唤怪物才能攻击/结算，防止无限空刷攻击数与奖励
        if (st.monsters.length > 0) {
          let row = null;
          if (reqRewardId > 0) {
            row = rows.find(function (r) { return num(r.key) === reqRewardId; }) ||
              rows.find(function (r) { return num(r.reward_lv) === reqRewardId; }) || null;
          }
          st.monsters.shift();
          st.historyAttackCount = num(st.historyAttackCount) + 1;
          st.todayRallyCount = num(st.todayRallyCount) + 1;
          if (!row && reqRewardId <= 0) {
            row = rows.filter(function (r) {
              return st.processRewardIds.indexOf(num(r.key)) < 0 && num(r.reward_lv) <= num(st.historyAttackCount);
            }).sort(function (a, b) { return num(a.reward_lv) - num(b.reward_lv); })[0] || null;
          }
          if (row) {
            const actualId = num(row.key);
            if (st.processRewardIds.indexOf(actualId) < 0 &&
                num(row.reward_lv) <= num(st.historyAttackCount)) {
              items = C.grantItems(s, row.reward);
              st.processRewardIds.push(actualId);
              st.rewardIdList.push(actualId);
              st.itemReceiveCount = num(st.itemReceiveCount) + 1;
            }
          }
          if (items.length) C.pushItems(s, out);
          C.save(s);
        }
        out.unshift({
          name: "SCGetJingweiProcessRewardResp",
          obj: { Items: items, RewardIdList: st.rewardIdList.map(num) }
        });
        return out;
      },

      // ================= 流星 =================
      CSMeteoActInfoReq: function (ctx, body) {
        const s = store.get();
        const st = meteoState(s);
        const b = body || {};
        C.save(s);
        return [{
          name: "SCMeteoActInfoNtf",
          obj: {
            VersionId: st.versionId,
            ActStartTs: num(st.actStartTs),
            InvolvedServerIds: st.involvedServerIds.map(num),
            BattleServerIds: st.battleServerIds.map(num),
            Vwid: num(b.Vwid) || num(s.player.roleId)
          }
        }];
      },

      CSMeteoActOtherDetailReq: function () {
        const s = store.get();
        const st = meteoState(s);
        return [{
          name: "SCMeteoActOtherDetailResp",
          obj: {
            ActStartTs: num(st.actStartTs),
            ActStatus: 1,
            InvolvedServerIds: st.involvedServerIds.map(num),
            BattleFieldWorldIds: [1]
          }
        }];
      },

      CSMeteoGetSelfRewardReq: function (ctx, body) {
        const s = store.get();
        const st = meteoState(s);
        const b = body || {};
        const rows = C.table("meteo_tbmeteosinglereward");
        const reqId = num(b.RewardId);
        const totalScore = Math.max(0, num(st.totalScore));
        let row = null;
        if (reqId > 0) {
          row = rows.find(function (r) { return num(r.id) === reqId; }) || null;
        } else {
          row = rows.filter(function (r) {
            return st.gainedRewardIds.indexOf(num(r.id)) < 0 && num(r.point_need) <= totalScore;
          }).sort(function (a, b) { return num(a.point_need) - num(b.point_need); })[0] || null;
        }
        const out = [];
        let rewards = [];
        if (row) {
          const rid = num(row.id);
          if (st.gainedRewardIds.indexOf(rid) < 0 && totalScore >= num(row.point_need)) {
            rewards = C.grantItems(s, row.point_reward);
            st.gainedRewardIds.push(rid);
            if (rewards.length) C.pushItems(s, out);
            C.save(s);
          }
        }
        out.unshift({
          name: "SCMeteoGetSelfRewardResp",
          obj: { Result: rewards.length ? 1 : 0, Rewards: rewards, GainedRewardIds: st.gainedRewardIds.map(num) }
        });
        return out;
      },

      CSMeteoQueryRoundDetailInfoReq: function (ctx, body) {
        const s = store.get();
        const st = meteoState(s);
        const b = body || {};
        st.roundIdx = num(b.RoundIdx, num(st.roundIdx, 1));
        const detail = st.roundDetail || {};
        C.save(s);
        return [{
          name: "SCMeteoQueryRoundDetailInfoResp",
          obj: {
            RoundDetail: {
              TotalSoldierDead: num(detail.TotalSoldierDead),
              TotalKickCityCount: num(detail.TotalKickCityCount)
            }
          }
        }];
      },

      CSMeteoQueryRoundRankingInfoReq: function (ctx, body) {
        const s = store.get();
        const st = meteoState(s);
        const b = body || {};
        const roundIdx = num(b.RoundIdx, num(st.roundIdx, 1));
        const rankType = num(b.RankType, 1);
        const ranked = C.rankedStates(function (x) {
          const xs = meteoState(x);
          return num(xs.totalScore) * 1000 + num(xs.roundIdx);
        }, 50);
        const roleRanks = ranked.map(function (x) { return C.roleSimple(x.state, { Score: x.score }); });
        const selfScore = num(st.totalScore);
        const selfIdx = ranked.findIndex(function (x) { return num(x.state.player.roleId) === num(s.player.roleId); });
        const guilds = [];
        ranked.forEach(function (x) {
          if (!x.state.guild) return;
          const gs = C.guildSimple(x.state, { Score: x.score });
          if (!guilds.some(function (g) { return num(g.GuildId) === num(gs.GuildId); })) guilds.push(gs);
        });
        return [{
          name: "SCMeteoQueryRoundRankingInfoResp",
          obj: {
            RoundIdx: roundIdx,
            RankType: rankType,
            ScoreList: ranked.map(function (x) { return x.score; }),
            RoleRankInfoList: roleRanks,
            RoleSelfInfo: C.roleSimple(s, { Score: selfScore, Rank: selfIdx >= 0 ? selfIdx + 1 : 1 }),
            GuildRankInfoList: guilds,
            GuildSelfInfo: s.guild ? C.guildSimple(s, { Score: selfScore }) : {},
            SelfScore: selfScore
          }
        }];
      },

      CSMeteoQuerySelfRewardProgressInfoReq: function () {
        const s = store.get();
        const st = meteoState(s);
        return [{
          name: "SCMeteoQuerySelfRewardProgressInfoResp",
          obj: {
            ActVersionId: 1,
            TotalScore: num(st.totalScore),
            GainedRewardIds: st.gainedRewardIds.map(num)
          }
        }];
      },

      CSMeteoQueryTownCarryInfoReq: function () {
        const s = store.get();
        const st = meteoState(s);
        const res = C.firstRow("meteo_tbmeteores");
        const carry = st.carryInfos.length ? st.carryInfos : (res ? C.pairsToItems(res.fin_reward) : []);
        return [{
          name: "SCMeteoQueryTownCarryInfoResp",
          obj: { CarryInfos: carry }
        }];
      },

      CSSlgMeteorNodeSearchV2: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const slg = s.slg || {};
        const x = num(slg.x, 15) + (num(b.MeteoCfgId) % 5);
        const y = num(slg.y, 15) + (num(b.MeteoCfgId) % 3);
        return [{
          name: "SCSlgMeteorNodeSearchV2",
          obj: { X: x, Y: y, NodeId: 900000 + num(b.MeteoCfgId) }
        }];
      },

      // ================= 冥霄 =================
      CSMingXiaoInfoReq: function () {
        const s = store.get();
        const st = mingxiaoState(s);
        return [{ name: "SCMingXiaoInfoResp", obj: { WeekChallengeCount: num(st.weekChallengeCount) } }];
      },

      CSMingXiaoActInfoReq: function (ctx, body) {
        const s = store.get();
        const st = mingxiaoState(s);
        const b = body || {};
        if (num(b.ActId) > 0) st.actId = num(b.ActId);
        C.save(s);
        return [{
          name: "SCMingXiaoActInfoResp",
          obj: {
            NextRefreshTimeMs: num(st.nextRefreshTimeMs),
            Pos: { X: num(st.posX, 20), Y: num(st.posY, 20), Vwid: num(s.player.roleId) },
            WeekChallengeCount: num(st.weekChallengeCount),
            RewardedIdList: st.rewardedIdList.map(num),
            WeekHuntCount: num(st.weekHuntCount)
          }
        }];
      },

      CSGetMingXiaoActProgressRewardReq: function (ctx, body) {
        const s = store.get();
        const st = mingxiaoState(s);
        const b = body || {};
        if (num(b.ActId) > 0) st.actId = num(b.ActId);
        const rows = C.table("world_invader_tbinvaderhunt");
        const requested = Array.isArray(b.RewardIdList) ? b.RewardIdList.map(num).filter(function (n) { return n > 0; }) : [];
        const ids = requested.length ? requested : rows.map(function (r) { return num(r.reward_id || r.id); }).filter(function (n) { return n > 0; });
        const rewarded = [];
        const rewards = [];
        const huntCount = num(st.weekHuntCount);
        ids.forEach(function (rid) {
          // 精确匹配档位，禁止取模兑底发奖
          const row = rows.find(function (r) {
            return num(r.reward_id) === rid || num(r.id) === rid;
          }) || null;
          if (!row) return;
          const canonicalId = num(row.reward_id) || num(row.id);
          if (st.actRewarded.indexOf(canonicalId) >= 0) return;
          // 校验真实狩猎积分/次数门槛
          if (huntCount < num(row.hunt_count)) return;
          const granted = C.grantItems(s, row.reward_config);
          if (!granted.length) return;
          granted.forEach(function (it) { rewards.push(it); });
          st.actRewarded.push(canonicalId);
          if (st.rewardedIdList.indexOf(canonicalId) < 0) st.rewardedIdList.push(canonicalId);
          rewarded.push(canonicalId);
        });
        const out = [];
        if (rewards.length) {
          C.pushItems(s, out);
          C.save(s);
        }
        out.unshift({
          name: "SCGetMingXiaoActProgressRewardResp",
          obj: { RewardedIdList: rewarded, rewards: rewards }
        });
        return out;
      },

      CSQueryMingXiaoAssistDetailReq: function (ctx, body) {
        const s = store.get();
        const st = mingxiaoState(s);
        const b = body || {};
        const nodeId = num(b.NodeId);
        const px = nodeId > 0 ? (nodeId % 100) : num(st.posX, 20);
        const py = nodeId > 0 ? (Math.floor(nodeId / 100) % 100) : num(st.posY, 20);
        return [{
          name: "SCQueryMingXiaoAssistDetailResp",
          obj: {
            NodeId: nodeId,
            PosX: px,
            PosY: py,
            ArmyInfos: [],
            PlayerInfos: [C.roleSimple(s)],
            GuildSimpleName: s.guild ? (s.guild.simpleName || s.guild.name || "") : ""
          }
        }];
      },

      CSQueryNearestMingXiaoInvaderReq: function () {
        const s = store.get();
        const st = mingxiaoState(s);
        return [{
          name: "SCQueryNearestMingXiaoInvaderResp",
          obj: { Pos: { X: num(st.posX, 20), Y: num(st.posY, 20), Vwid: num(s.player.roleId) } }
        }];
      }
    },
    responseNames: {
      CSMeteoActInfoReq: "SCMeteoActInfoNtf"
    }
  };
};
