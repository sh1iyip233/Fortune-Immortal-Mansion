"use strict";
/*
 * 通用排行榜 / 斗法排行 / 高光（ServerAge）协议：
 * CSLeaderboard*、CSFightRankListReq、CSHighLight*、CSRoleHighLight。
 * 榜单根据本机已有角色存档实时聚合，高光按 server_era_* 配置与角色真实进度生成。
 */

module.exports = function createRankHighlightHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function nowSec() { return Math.floor(Date.now() / 1000); }

  function leaderboardRows() {
    return C.table("leaderboard_tbleaderboard");
  }

  function boardById(id) {
    const target = num(id);
    return leaderboardRows().find(function (r) { return num(r && r.id) === target; }) || null;
  }

  function isGuildBoard(row) {
    return !!row && (num(row.group) === 2 || num(row.id) >= 201 && num(row.id) < 1000);
  }

  function sumObjectValues(obj) {
    if (!obj || typeof obj !== "object") return 0;
    return Object.keys(obj).reduce(function (a, k) {
      const v = obj[k];
      if (typeof v === "number") return a + (Number.isFinite(v) ? Math.max(0, v) : 0);
      if (v && typeof v === "object" && Number.isFinite(Number(v.level))) return a + Math.max(0, Number(v.level));
      return a;
    }, 0);
  }

  function scoreForBoard(st, row) {
    const id = num(row && row.id);
    const type = num(row && row.type, id);
    const battle = st.battle || {};
    const kills = (st.worldMonsterKills && typeof st.worldMonsterKills === "object")
      ? Object.keys(st.worldMonsterKills).reduce(function (a, k) {
        return a + Math.max(0, num(st.worldMonsterKills[k]));
      }, 0)
      : 0;
    switch (id) {
      case 101:
        return Math.max(1, Math.round(num(api.playerCombatScore ? api.playerCombatScore(st) : 1)));
      case 102:
      case 109:
      case 110:
      case 111:
        return Math.max(1, num(st.player && st.player.realm, 1) || 1);
      case 103:
        return (st.fairies || []).reduce(function (a, f) { return a + Math.max(0, num(f && f.level, 1)); }, 0) || 1;
      case 104:
        return Math.max(num(battle.pass), num(battle.stage), 0);
      case 105:
      case 116:
        return kills + num(st.counters && st.counters.worldMonsters);
      case 106:
        return (st.fairies || []).reduce(function (a, f) { return Math.max(a, num(f && f.level, 1)); }, 0) || 0;
      case 107:
        return sumObjectValues(st.technology && st.technology.nodes);
      case 108:
        return num(st.social && st.social.likeCount);
      case 112:
        return num(st.counters && st.counters.draws);
      case 113:
      case 114:
      case 115:
      case 117:
      case 10090:
      case 10097:
      case 10100:
        return num(st.activityScores && st.activityScores[String(id)]) ||
          num(st.counters && st.counters["board_" + id]);
      default:
        if (type === 108) return num(st.social && st.social.likeCount);
        if (type === 104) return Math.max(num(battle.pass), num(battle.stage), 0);
        if (type === 105 || type === 116) return kills;
        return Math.max(1, Math.round(num(api.playerCombatScore ? api.playerCombatScore(st) : 1)));
    }
  }

  function guildEntries(serverId) {
    const map = new Map();
    C.allRoleEntries().forEach(function (entry) {
      const st = entry.state;
      if (!st || !st.guild || !num(st.guild.id)) return;
      const sid = C.serverIdOf(st);
      if (serverId && sid !== serverId) return;
      const gid = num(st.guild.id);
      if (!map.has(gid)) {
        map.set(gid, {
          guildId: gid,
          guild: st.guild,
          serverId: sid,
          states: []
        });
      }
      map.get(gid).states.push(st);
    });
    return Array.from(map.values());
  }

  function guildInfoObj(item) {
    const g = item.guild || {};
    const members = Array.isArray(g.members) ? g.members : [];
    const states = item.states || [];
    return {
      GuildID: num(item.guildId),
      ServerID: num(item.serverId, 1) || 1,
      GuildName: g.name || "",
      GuildFlag: num(g.flag, 1) || 1,
      CombatScore: states.reduce(function (a, st) {
        return a + Math.max(1, Math.round(num(api.playerCombatScore ? api.playerCombatScore(st) : 1)));
      }, 0),
      InnerNotice: g.innerNotice || g.notice || "",
      OuterNotice: g.notice || "",
      IsDisbanded: false,
      NeedApprove: !!g.needApprove,
      CreateTimestamp: num(g.createTime),
      HistoryBattleScore: 0,
      MemberCount: members.length || states.length,
      PresidentRoleId: num(g.presidentRoleId),
      PresidentName: "",
      Exp: num(g.exp),
      SevenDayActiveValue: 0,
      Level: num(g.level, 1) || 1,
      OrgServerId: num(item.serverId, 1) || 1,
      GuildFlagColor: num(g.flagColor),
      GuildSimpleName: g.simpleName || String(g.name || "").slice(0, 2),
      GuildSect: num(g.sect),
      GuildBannerColor: num(g.bannerColor),
      SpiritPoolExp: num(g.spiritPoolExp),
      RepairExp: num(g.repairExp)
    };
  }

  function guildScore(item, row) {
    const states = item.states || [];
    const boardId = num(row && row.id);
    if (boardId === 201 || boardId === 203) {
      return states.reduce(function (a, st) {
        return a + Math.max(1, Math.round(num(api.playerCombatScore ? api.playerCombatScore(st) : 1)));
      }, 0);
    }
    if (boardId === 202 || boardId === 204) {
      return states.reduce(function (a, st) {
        return a + (st.worldMonsterKills && typeof st.worldMonsterKills === "object"
          ? Object.keys(st.worldMonsterKills).reduce(function (b, k) { return b + Math.max(0, num(st.worldMonsterKills[k])); }, 0)
          : 0);
      }, 0);
    }
    return guildInfoObj(item).CombatScore;
  }

  function rankedBoard(boardId, serverId) {
    const row = boardById(boardId);
    if (!row) return { row: null, entries: [], idList: [] };
    const entries = [];
    const idList = [];
    if (isGuildBoard(row)) {
      const guilds = guildEntries(serverId);
      guilds.sort(function (a, b) {
        const diff = guildScore(b, row) - guildScore(a, row);
        return diff !== 0 ? diff : num(a.guildId) - num(b.guildId);
      });
      guilds.forEach(function (item) {
        entries.push({
          Id: num(row.id),
          GuildInfo: guildInfoObj(item),
          Score: guildScore(item, row),
          TimeStampSec: nowSec(),
          BeLikeCnt: 0
        });
        idList.push(num(item.guildId));
      });
    } else {
      const roles = C.allRoleEntries().filter(function (entry) {
        if (serverId && num(entry.serverId, 1) !== serverId) return false;
        return !!entry.state;
      });
      roles.forEach(function (entry) {
        entries.push({
          Id: num(row.id),
          RoleInfo: C.roleSimpleOfState(entry.state, false),
          Score: scoreForBoard(entry.state, row),
          TimeStampSec: nowSec(),
          BeLikeCnt: 0,
          _roleId: num(entry.roleId)
        });
      });
      entries.sort(function (a, b) {
        const diff = num(b.Score) - num(a.Score);
        return diff !== 0 ? diff : num(a._roleId) - num(b._roleId);
      });
      entries.forEach(function (e) { idList.push(num(e._roleId)); });
    }
    return { row: row, entries: entries, idList: idList };
  }

  function stripInternal(entry) {
    if (!entry) return entry;
    const out = Object.assign({}, entry);
    delete out._roleId;
    return out;
  }

  function highlightState(s) {
    if (!s.highlight || typeof s.highlight !== "object") s.highlight = {};
    const st = s.highlight;
    if (!Array.isArray(st.readCfgIds)) st.readCfgIds = [];
    if (!Array.isArray(st.rewardedCfgIds)) st.rewardedCfgIds = [];
    return st;
  }

  function eraConstant() {
    const rows = C.table("server_era_tberaconstant");
    return rows[0] || {};
  }

  function virtualYears(st, now) {
    const c = eraConstant();
    const initialAge = num(c.initial_player_age, 14) || 14;
    const perYearMs = Math.max(1, num(c.real_time_per_virtual_year, 3600) || 3600) * 1000;
    const start = num(st.createdAt, now);
    return Math.max(0, Math.floor((now - start) / perYearMs)) + initialAge;
  }

  function personalEventMet(st, row, now) {
    const p = st.player || {};
    const type = num(row.event_type);
    const param = Array.isArray(row.event_param) ? row.event_param : [];
    if (type === 1) return num(p.realm, 1) >= num(param[0]);
    if (type === 2) return !!(st.guild && num(st.guild.id));
    if (type === 4) {
      const th = C.worldData().throne || {};
      const rid = num(p.roleId);
      return Object.keys(th.occupyRoleByServer || {}).some(function (k) {
        return num(th.occupyRoleByServer[k]) === rid;
      }) || !!(th.offices && th.offices[String(rid)]);
    }
    if (type === 5) return (st.artifacts || []).length >= num(param[0]);
    if (type === 6) return !!(st.couple && num(st.couple.partnerRoleId) > 0);
    if (type === 7) return num(st.couple && st.couple.divorceCount) > 0;
    if (type === 8) {
      const start = num(st.couple && st.couple.startTime);
      const c = eraConstant();
      const perYearMs = Math.max(1, num(c.real_time_per_virtual_year, 3600) || 3600) * 1000;
      const years = start > 0 ? Math.floor((now - start) / perYearMs) : 0;
      return years >= num(param[0]);
    }
    if (type === 9) {
      return num(p.realm, 1) >= 45 || !!(st.feisheng && (st.feisheng.done || num(st.feisheng.time)));
    }
    return false;
  }

  function personalEventValue(st, row) {
    const type = num(row.event_type);
    const param = Array.isArray(row.event_param) ? row.event_param : [];
    if (type === 1 || type === 5 || type === 8) return num(param[0]);
    if (type === 2 || type === 9) return st.guild ? num(st.guild.id) : 0;
    if (type === 6) return num(st.couple && st.couple.partnerRoleId);
    if (type === 7) return num(st.couple && st.couple.divorceCount);
    return num(param[0]);
  }

  function personalEventValue2(st, row) {
    const type = num(row.event_type);
    if (type === 2 || type === 9) return st.guild ? (st.guild.name || "") : "";
    if (type === 6 || type === 7) return (st.couple && st.couple.partnerName) || "";
    return "";
  }

  function buildEntity(st, row, now, forceRead) {
    const sh = highlightState(st);
    const cfgId = num(row.id);
    return {
      RoleId: num(st.player && st.player.roleId),
      TimeStampSec: nowSec(),
      AgeAtTheTime: virtualYears(st, now),
      CfgId: cfgId,
      Value1: personalEventValue(st, row),
      Value2: personalEventValue2(st, row),
      IsRead: forceRead ? true : sh.readCfgIds.indexOf(cfgId) >= 0,
      ServerId: C.serverIdOf(st),
      YearAtTheTime: virtualYears(st, now)
    };
  }

  function personalHighlights(st, now) {
    const out = [];
    if (!st || !st.player) return out;
    C.table("server_era_tberapersonalevent").forEach(function (row) {
      if (personalEventMet(st, row, now)) out.push(buildEntity(st, row, now, false));
    });
    out.sort(function (a, b) { return num(a.CfgId) - num(b.CfgId); });
    return out;
  }

  function globalRows() {
    return C.table("server_era_tberaglobalevent");
  }

  function globalRowById(id) {
    const target = num(id);
    return globalRows().find(function (r) { return num(r && r.id) === target; }) || null;
  }

  function globalAchiever(row, entries, now) {
    const type = num(row.event_type);
    const param = Array.isArray(row.event_param) ? row.event_param : [];
    let best = null;
    (entries || []).forEach(function (entry) {
      const st = entry.state;
      if (!st || !st.player) return;
      let met = false;
      if (type === 1) met = num(st.player.realm, 1) >= num(param[0]);
      else if (type === 2) {
        if (st.guild && num(st.guild.id)) met = true;
        else if (param.length && num(param[0]) > 0 && num(param[0]) <= 45) met = num(st.player.realm, 1) >= num(param[0]);
      }
      else if (type === 3) {
        const kills = st.worldMonsterKills ? Object.keys(st.worldMonsterKills).reduce(function (a, k) {
          return a + Math.max(0, num(st.worldMonsterKills[k]));
        }, 0) : 0;
        met = kills > 0 || num(st.player.realm, 1) >= 30;
      } else if (type === 4) {
        const th = C.worldData().throne || {};
        const rid = num(st.player.roleId);
        met = Object.keys(th.occupyRoleByServer || {}).some(function (k) {
          return num(th.occupyRoleByServer[k]) === rid;
        }) || !!(th.offices && th.offices[String(rid)]);
      }
      if (!met) return;
      if (!best) best = { entry: entry, state: st };
      else {
        const scoreA = num(api.playerCombatScore ? api.playerCombatScore(st) : 1);
        const scoreB = num(api.playerCombatScore ? api.playerCombatScore(best.state) : 1);
        if (scoreA > scoreB) best = { entry: entry, state: st };
      }
    });
    if (!best) return null;
    const st = best.state;
    const sh = highlightState(st);
    const cfgId = num(row.id);
    const age = virtualYears(st, now);
    return {
      RoleId: num(st.player.roleId),
      TimeStampSec: nowSec(),
      AgeAtTheTime: age,
      CfgId: cfgId,
      Value1: num(param[0]),
      Value2: st.guild ? (st.guild.name || "") : "",
      IsRead: sh.readCfgIds.indexOf(cfgId) >= 0,
      ServerId: C.serverIdOf(st),
      YearAtTheTime: age
    };
  }

  function serverRoleEntries(serverId) {
    return C.allRoleEntries().filter(function (entry) {
      return entry.state && (!serverId || num(entry.serverId, 1) === num(serverId));
    });
  }

  function globalRewardRowEligible(row, serverId, now) {
    const entries = serverRoleEntries(serverId);
    return globalAchiever(row, entries, now);
  }

  function parseItems(items) {
    return (items || []).map(function (it) { return { ItemId: num(it.ItemId), ItemNum: num(it.ItemNum) }; });
  }

  function highlightLoginPushes(s, ctx) {
    const now = Date.now();
    const serverId = C.serverIdOf(s);
    const sh = highlightState(s);
    const rewarded = sh.rewardedCfgIds.map(Number);
    const entries = serverRoleEntries(serverId);
    const cfgIds = [];
    globalRows().forEach(function (row) {
      const id = num(row && row.id);
      if (!(id > 0) || rewarded.indexOf(id) >= 0) return;
      if (globalAchiever(row, entries, now)) cfgIds.push(id);
    });
    const out = [C.build("SCHighLightMainPageRewardNotify", { CfgIds: cfgIds })];
    try {
      out.push(C.build("SCRoleHighLight", { HighLightEntities: personalHighlights(s, now) }));
    } catch (e) {}
    return out;
  }

  return {
    loginPushes: highlightLoginPushes,
    handlers: {
      CSLeaderboardListReq: function (ctx, body) {
        const infoList = [];
        leaderboardRows().forEach(function (row) {
          const ranked = rankedBoard(row.id, 0);
          if (ranked.entries.length) {
            const first = ranked.entries[0];
            infoList.push(Object.assign(stripInternal(first), { Id: num(row.id) }));
          } else {
            infoList.push({ Id: num(row.id), Score: 0, TimeStampSec: nowSec(), BeLikeCnt: 0 });
          }
        });
        return [C.build("SCLeaderboardListResp", { InfoList: infoList })];
      },

      CSLeaderboardGetDetailReq: function (ctx, body) {
        const s = store.get();
        const boardId = num(body && body.Id);
        const ranked = rankedBoard(boardId, 0);
        const serverStart = Math.floor(num(s && s.createdAt, Date.now()) / 1000);
        if (!ranked.row) {
          return [C.build("SCLeaderboardGetDetailResp", {
            Id: boardId,
            IdList: [],
            InfoList: [],
            Board1021StartTimeStampSec: serverStart
          })];
        }
        return [C.build("SCLeaderboardGetDetailResp", {
          Id: num(ranked.row.id),
          IdList: ranked.idList,
          InfoList: ranked.entries.map(stripInternal),
          Board1021StartTimeStampSec: serverStart
        })];
      },

      CSLeaderboardGetPlayerInfoReq: function (ctx, body) {
        const boardId = num(body && body.Id);
        const ids = Array.isArray(body && body.IdList) ? body.IdList.map(Number) : [];
        const ranked = rankedBoard(boardId, 0);
        const out = [];
        if (ranked.row) {
          ids.forEach(function (id) {
            const hit = ranked.entries.find(function (e) {
              if (isGuildBoard(ranked.row)) return num(e.GuildInfo && e.GuildInfo.GuildID) === num(id);
              return num(e._roleId) === num(id);
            });
            if (hit) out.push(stripInternal(hit));
          });
        }
        return [C.build("SCLeaderboardGetPlayerInfoResp", { Id: boardId, InfoList: out })];
      },

      CSLeaderboardLike: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const targetId = num(body && body.TargetRoleId);
        const c = eraConstant();
        const limit = Math.max(1, num(c.daily_like_limit, 3) || 3);
        const rewardPairs = Array.isArray(c.like_reward) ? c.like_reward : [[2, 10]];
        const fail = function () {
          return [C.build("SCLeaderboardLike", { items: [] })];
        };
        if (!targetId || targetId === selfId) return fail();
        const targetEntry = C.findRoleEntry(targetId);
        if (!targetEntry || !targetEntry.state) return fail();
        const day = C.todayKey(Date.now());
        if (!s.social || typeof s.social !== "object") s.social = {};
        if (s.social.likeDay !== day) {
          s.social.likeDay = day;
          s.social.likeCountToday = 0;
        }
        const used = num(s.social.likeCountToday);
        if (used >= limit) return fail();
        s.social.likeCountToday = used + 1;
        const ok = C.mutateRole(targetId, function (ts) {
          if (!ts.social || typeof ts.social !== "object") ts.social = {};
          ts.social.likeCount = num(ts.social.likeCount) + 1;
        });
        if (!ok) return fail();
        const items = C.grantItems(s, rewardPairs);
        C.save(s);
        const out = [C.build("SCLeaderboardLike", { items: items })];
        C.pushItems(s, out);
        return out;
      },

      CSFightRankListReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const requested = num(body && body.RoleId) || selfId;
        const cnt = Math.max(1, Math.min(50, num(body && body.Cnt, 10) || 10));
        const roles = C.allRoleEntries().filter(function (entry) { return !!entry.state; }).map(function (entry) {
          const arena = entry.state.arena || {};
          return {
            roleId: num(entry.roleId),
            state: entry.state,
            score: num(arena.score, 1000),
            lastDayRank: num(arena.rank, 0)
          };
        });
        roles.sort(function (a, b) {
          const diff = b.score - a.score;
          return diff !== 0 ? diff : a.roleId - b.roleId;
        });
        let idx = roles.findIndex(function (r) { return r.roleId === requested; });
        if (idx < 0) idx = 0;
        const start = Math.max(0, Math.min(roles.length - cnt, idx - Math.floor(cnt / 2)));
        const slice = roles.slice(start, start + cnt);
        const rankList = slice.map(function (r, i) {
          const rank = start + i + 1;
          return {
            CurRank: rank,
            CurScore: r.score,
            LastDayRank: r.lastDayRank || rank,
            RoleSimple: C.roleSimpleOfState(r.state, false)
          };
        });
        return [C.build("SCFightRankListResp", { RoleId: requested, RankList: rankList })];
      },

      CSRoleHighLight: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const targetId = num(body && body.RoleId) || selfId;
        const entry = targetId === selfId ? { state: s } : C.findRoleEntry(targetId);
        const now = Date.now();
        const list = entry && entry.state ? personalHighlights(entry.state, now) : [];
        return [C.build("SCRoleHighLight", { HighLightEntities: list })];
      },

      CSHighLightMainPageList: function (ctx, body) {
        const s = store.get();
        const serverId = num(body && body.QueryServerId) || C.serverIdOf(s);
        const now = Date.now();
        const entries = serverRoleEntries(serverId);
        // Realm top role on the queried server.
        let top = null;
        entries.forEach(function (entry) {
          if (!top) { top = entry; return; }
          const ra = num(entry.state.player && entry.state.player.realm, 1);
          const rb = num(top.state.player && top.state.player.realm, 1);
          if (ra > rb) top = entry;
          else if (ra === rb) {
            const ca = num(api.playerCombatScore ? api.playerCombatScore(entry.state) : 1);
            const cb = num(api.playerCombatScore ? api.playerCombatScore(top.state) : 1);
            if (ca > cb) top = entry;
          }
        });
        const wanted = Array.isArray(body && body.CfgIds) ? body.CfgIds.map(Number).filter(function (x) { return x > 0; }) : [];
        const rows = globalRows().filter(function (row) {
          if (wanted.length && wanted.indexOf(num(row.id)) < 0) return false;
          return true;
        });
        const map = {};
        const cfgIds = [];
        rows.forEach(function (row) {
          const cfgId = num(row.id);
          cfgIds.push(cfgId);
          const ent = globalAchiever(row, entries, now);
          if (ent) map[String(cfgId)] = ent;
        });
        const sh = highlightState(s);
        return [C.build("SCHighLightMainPageList", {
          RealmTopRoleId: top ? num(top.roleId) : 0,
          CfgIds: cfgIds,
          HighLightEntities: map,
          RewardedCfgIds: sh.rewardedCfgIds.map(Number),
          QueryServerId: serverId
        })];
      },

      CSHighLightMainPageReward: function (ctx, body) {
        const s = store.get();
        const serverId = C.serverIdOf(s);
        const cfgId = num(body && body.CfgId);
        const sh = highlightState(s);
        const row = globalRowById(cfgId);
        const fail = function () {
          return [C.build("SCHighLightMainPageReward", {
            RewardedCfgIds: sh.rewardedCfgIds.map(Number),
            Items: []
          })];
        };
        if (!row || sh.rewardedCfgIds.indexOf(cfgId) >= 0) return fail();
        const now = Date.now();
        if (!globalRewardRowEligible(row, serverId, now)) return fail();
        const items = C.grantItems(s, row.reward);
        sh.rewardedCfgIds.push(cfgId);
        C.save(s);
        const out = [C.build("SCHighLightMainPageReward", {
          RewardedCfgIds: sh.rewardedCfgIds.map(Number),
          Items: parseItems(items)
        })];
        C.pushItems(s, out);
        return out;
      },

      CSHighLightMarkAsRead: function (ctx, body) {
        const s = store.get();
        const sh = highlightState(s);
        const ids = Array.isArray(body && body.CfgId) ? body.CfgId.map(Number) : [];
        ids.forEach(function (id) {
          if (id > 0 && sh.readCfgIds.indexOf(id) < 0) sh.readCfgIds.push(id);
        });
        C.save(s);
        return [C.build("SCHighLightMarkAsRead", {})];
      },

      CSHighLightOneYearDetail: function (ctx, body) {
        const s = store.get();
        const queryCfgId = num(body && body.QueryCfgId);
        const serverId = num(body && body.QueryServerId) || C.serverIdOf(s);
        const now = Date.now();
        const entries = serverRoleEntries(serverId);
        let list = [];
        const globalRow = globalRowById(queryCfgId);
        if (globalRow) {
          entries.forEach(function (entry) {
            const st = entry.state;
            if (!st) return;
            const ent = globalAchiever({ id: queryCfgId, event_type: globalRow.event_type, event_param: globalRow.event_param }, [entry], now);
            if (ent) list.push(ent);
          });
        } else {
          const row = C.table("server_era_tberapersonalevent").find(function (r) { return num(r && r.id) === queryCfgId; });
          if (row) {
            entries.forEach(function (entry) {
              const st = entry.state;
              if (st && personalEventMet(st, row, now)) list.push(buildEntity(st, row, now, false));
            });
          }
        }
        return [C.build("SCHighLightOneYearDetail", { HighLightEntities: list, QueryServerId: serverId })];
      }
    },
    responseNames: {
      CSLeaderboardListReq: "SCLeaderboardListResp",
      CSLeaderboardGetDetailReq: "SCLeaderboardGetDetailResp",
      CSLeaderboardGetPlayerInfoReq: "SCLeaderboardGetPlayerInfoResp",
      CSLeaderboardLike: "SCLeaderboardLike",
      CSFightRankListReq: "SCFightRankListResp",
      CSRoleHighLight: "SCRoleHighLight",
      CSHighLightMainPageList: "SCHighLightMainPageList",
      CSHighLightMainPageReward: "SCHighLightMainPageReward",
      CSHighLightMarkAsRead: "SCHighLightMarkAsRead",
      CSHighLightOneYearDetail: "SCHighLightOneYearDetail"
    }
  };
};
