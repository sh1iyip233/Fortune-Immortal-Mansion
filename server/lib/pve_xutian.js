"use strict";
/* 虚天 / 灵墟探索、队伍、排行与战报 */

module.exports = function createXutianHandlers(api, C) {
  const store = C.store;
  const num = C.num;
  const MAX_REFRESH_PER_DAY = 5;
  const MAX_BATTLE_PER_DAY = 50;

  function xutianState(s) {
    const nowSec = Math.floor(C.now() / 1000);
    const st = C.stateFor(s, "xutian", function () {
      return {
        activityId: 1,
        periodStart: nowSec,
        periodEnd: nowSec + 7 * 86400,
        teamEnd: nowSec + 3 * 86400,
        exploreStart: nowSec,
        phase: 1,
        groupId: 1,
        serverIds: [num(s.player.serverId, 1)],
        energy: 10,
        energyLimit: 10,
        nextEnergySec: nowSec + 600,
        buyCount: 0,
        buyResetAtSec: nowSec + 86400,
        stage: 1,
        hp: 10000,
        maxHp: 10000,
        score: 0,
        stones: 0,
        explored: false,
        killCounts: {},
        attackCdUntilSec: 0,
        pendingBattleReportId: "",
        team: null,
        teams: [],
        encounter: null,
        marks: [],
        logs: [],
        nextEncounterId: 1,
        nextLogId: 1,
        nextTeamId: 1,
        formation: { FairyPositions: {}, ArtifactPositions: {}, FaBaoSkinId: 0 },
        requestIds: {},
        revision: 1,
        refreshCount: 0,
        refreshDayKey: C.dayKey(),
        battleCount: 0,
        battleDayKey: C.dayKey()
      };
    });
    if (!Array.isArray(st.logs)) st.logs = [];
    if (!Array.isArray(st.marks)) st.marks = [];
    if (!Array.isArray(st.teams)) st.teams = [];
    if (!st.killCounts || typeof st.killCounts !== "object") st.killCounts = {};
    if (!st.formation || typeof st.formation !== "object") st.formation = { FairyPositions: {}, ArtifactPositions: {}, FaBaoSkinId: 0 };
    if (!st.requestIds || typeof st.requestIds !== "object") st.requestIds = {};
    if (!st.tags) st.tags = {};
    if (st.refreshDayKey !== C.dayKey()) {
      st.refreshDayKey = C.dayKey();
      st.refreshCount = 0;
    }
    if (st.battleDayKey !== C.dayKey()) {
      st.battleDayKey = C.dayKey();
      st.battleCount = 0;
    }
    // 体力自然恢复（每 600 秒 1 点）
    const now = Math.floor(C.now() / 1000);
    if (now >= num(st.nextEnergySec)) {
      const gain = Math.floor((now - num(st.nextEnergySec)) / 600) + 1;
      st.energy = Math.min(num(st.energyLimit, 10), num(st.energy) + gain);
      st.nextEnergySec = now + 600;
    }
    if (now >= num(st.buyResetAtSec)) {
      st.buyCount = 0;
      st.buyResetAtSec = now + 86400;
    }
    return st;
  }

  function memberObj(s, st, extra) {
    return Object.assign({
      Role: C.roleSimple(s),
      TeamId: st.team ? num(st.team.id) : 0,
      Stage: num(st.stage, 1),
      Hp: num(st.hp, 10000),
      MaxHp: num(st.maxHp, 10000),
      Score: num(st.score),
      Stones: num(st.stones),
      Explored: !!st.explored
    }, extra || {});
  }

  function teamObj(s, st, team, withMembers) {
    if (!team) return null;
    const members = [];
    if (withMembers !== false) {
      const ids = Array.isArray(team.members) && team.members.length ? team.members : [num(s.player.roleId)];
      ids.forEach(function (rid) {
        if (num(rid) === num(s.player.roleId)) {
          members.push(memberObj(s, st));
          return;
        }
        const other = C.allStates(50).find(function (x) { return num(x.player.roleId) === num(rid); });
        if (other) {
          const ost = xutianState(other);
          members.push({
            Role: C.roleSimple(other),
            TeamId: num(team.id),
            Stage: num(ost.stage, 1),
            Hp: num(ost.hp, 10000),
            MaxHp: num(ost.maxHp, 10000),
            Score: num(ost.score),
            Stones: num(ost.stones),
            Explored: !!ost.explored
          });
        }
      });
    }
    return {
      Id: num(team.id),
      Name: team.name || ("虚天小队" + num(team.id)),
      LeaderId: num(team.leaderId, num(s.player.roleId)),
      Members: members,
      Applications: Array.isArray(team.applications) ? team.applications.map(function (rid) {
        const other = C.allStates(50).find(function (x) { return num(x.player.roleId) === num(rid); });
        return {
          Role: other ? C.roleSimple(other) : C.roleSimple(s),
          TeamId: num(team.id),
          Stage: 1,
          Hp: 10000,
          MaxHp: 10000,
          Score: 0,
          Stones: 0,
          Explored: false
        };
      }) : [],
      Stones: num(team.stones),
      Combat: Math.round(typeof api.playerCombatScore === "function" ? api.playerCombatScore(s) : 1),
      Automatic: !!team.automatic
    };
  }

  function infoObj(s) {
    const st = xutianState(s);
    const nowSec = Math.floor(C.now() / 1000);
    const member = memberObj(s, st);
    return {
      ActivityId: num(st.activityId, 1),
      PeriodStart: num(st.periodStart),
      PeriodEnd: num(st.periodEnd),
      TeamEnd: num(st.teamEnd),
      ExploreStart: num(st.exploreStart),
      Phase: num(st.phase, 1),
      GroupId: num(st.groupId, 1),
      ServerIds: Array.isArray(st.serverIds) ? st.serverIds.map(num) : [1],
      Self: {
        Member: member,
        Energy: num(st.energy),
        EnergyLimit: num(st.energyLimit, 10),
        NextEnergySec: num(st.nextEnergySec),
        BuyCount: num(st.buyCount),
        BuyResetAtSec: num(st.buyResetAtSec),
        KillCounts: st.killCounts,
        AttackCdUntilSec: num(st.attackCdUntilSec),
        PendingBattleReportId: st.pendingBattleReportId || ""
      },
      Team: teamObj(s, st, st.team),
      Encounter: st.encounter || null,
      Marks: st.marks.slice(0, 20).map(function (m) {
        return { Owner: m.Owner || C.roleSimple(s), Encounter: m.Encounter };
      }),
      ServerTime: nowSec,
      Revision: num(st.revision, 1),
      ExplorationOpen: true,
      NextOpenSec: num(st.exploreStart),
      CloseSec: num(st.periodEnd),
      CanBuyEnergy: num(st.buyCount) < 5
    };
  }

  function battlePower(s) {
    return Math.max(100, Math.round(typeof api.playerCombatScore === "function" ? api.playerCombatScore(s) : 100));
  }

  function makeEncounter(s, st) {
    const seq = num(st.nextEncounterId, 1);
    st.nextEncounterId = seq + 1;
    const maxHp = Math.max(2000, Math.round(battlePower(s) * 8));
    const kind = seq % 3;
    const enc = {
      Id: seq,
      OwnerId: num(s.player.roleId),
      Stage: num(st.stage, 1),
      ConfigId: 1000 + (seq % 20),
      RewardId: 1001 + (seq % 9),
      Score: 100 + seq * 5,
      PaidEnergy: 1,
      State: 0,
      Monster: { MonsterId: 30000 + (seq % 10), Hp: maxHp, MaxHp: maxHp }
    };
    if (kind === 1) {
      enc.PlayerMirror = { Target: C.roleSimple(s), Hp: maxHp, MaxHp: maxHp };
    }
    return enc;
  }

  function encounterHp(enc) {
    if (!enc) return 0;
    if (enc.Monster) return num(enc.Monster.Hp);
    if (enc.PlayerMirror) return num(enc.PlayerMirror.Hp);
    return 0;
  }

  function damageEncounter(enc, dmg) {
    if (!enc) return;
    if (enc.Monster) enc.Monster.Hp = Math.max(0, num(enc.Monster.Hp) - dmg);
    if (enc.PlayerMirror) enc.PlayerMirror.Hp = Math.max(0, num(enc.PlayerMirror.Hp) - dmg);
    if (encounterHp(enc) <= 0) enc.State = 2;
  }

  function addLog(s, st, kind, result, target, enc, dmg) {
    const id = num(st.nextLogId, 1);
    st.nextLogId = id + 1;
    st.logs.unshift({
      LogId: id,
      TeamId: st.team ? num(st.team.id) : 0,
      Stage: num(st.stage, 1),
      Kind: kind,
      Result: result,
      Actor: C.roleSimple(s),
      Target: target || C.roleSimple(s),
      EncounterConfigId: enc ? num(enc.ConfigId) : 0,
      Damage: num(dmg),
      CreatedSec: Math.floor(C.now() / 1000),
      ReportId: "xutian-" + id
    });
    if (st.logs.length > 200) st.logs.length = 200;
  }

  function battleRewards(s, st, enc) {
    const items = C.grantItems(s, [{ ItemId: 3, ItemNum: 1000 }, { ItemId: 2, ItemNum: 10 }, { ItemId: 4, ItemNum: 300 }]);
    st.score = num(st.score) + num(enc.Score, 100);
    st.stones = num(st.stones) + 10;
    if (st.team) st.team.stones = num(st.team.stones) + 10;
    const key = String(num(enc.ConfigId));
    st.killCounts[key] = num(st.killCounts[key]) + 1;
    st.revision = num(st.revision, 1) + 1;
    return items;
  }

  function idempotent(st, requestId) {
    const key = String(requestId || "");
    if (!key) return null;
    if (st.requestIds[key]) return true;
    st.requestIds[key] = 1;
    return false;
  }

  function ensureTeam(s, st) {
    if (!st.team) return null;
    const list = st.teams;
    const idx = list.findIndex(function (t) { return num(t.id) === num(st.team.id); });
    if (idx >= 0) list[idx] = st.team; else list.push(st.team);
    return st.team;
  }

  return {
    handlers: {
      CSXutianInfoReq: function () {
        const s = store.get();
        return [{ name: "SCXutianInfoResp", obj: { Info: infoObj(s) } }];
      },

      CSXutianTeamListReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        const search = String(b.Search || "").toLowerCase();
        const offset = Math.max(0, num(b.Offset));
        const limit = Math.max(1, Math.min(50, num(b.Limit, 20)));
        const all = [];
        if (st.team) {
          const t = st.team;
          all.push({ Id: num(t.id), Name: t.name || ("虚天小队" + num(t.id)), LeaderId: num(t.leaderId, num(s.player.roleId)), Members: (t.members || [num(s.player.roleId)]).map(function () { return memberObj(s, st); }), Applications: [], Stones: num(t.stones), Combat: battlePower(s), Automatic: !!t.automatic });
        }
        st.teams.forEach(function (t) {
          if (st.team && num(t.id) === num(st.team.id)) return;
          all.push({ Id: num(t.id), Name: t.name || ("虚天小队" + num(t.id)), LeaderId: num(t.leaderId, num(s.player.roleId)), Members: (t.members || []).map(function () { return memberObj(s, st); }), Applications: [], Stones: num(t.stones), Combat: battlePower(s), Automatic: !!t.automatic });
        });
        const filtered = search ? all.filter(function (t) { return String(t.Name).toLowerCase().indexOf(search) >= 0; }) : all;
        const page = filtered.slice(offset, offset + limit);
        return [{
          name: "SCXutianTeamListResp",
          obj: { Info: infoObj(s), Teams: page, NextOffset: offset + page.length, HasMore: offset + page.length < filtered.length }
        }];
      },

      CSXutianTeamOperateReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        const op = num(b.Operation);
        const roleId = num(s.player.roleId);
        const dup = idempotent(st, b.RequestId);
        if (!dup) {
          if (op === 1 || (b.Name && !st.team && op !== 7)) {
            if (!st.team) {
              const id = num(st.nextTeamId, 1);
              st.nextTeamId = id + 1;
              st.team = { id: id, name: String(b.Name || "虚天小队"), leaderId: roleId, members: [roleId], applications: [], stones: 0, automatic: false };
              ensureTeam(s, st);
            }
          } else if (op === 6 || (op === 0 && b.TeamId === 0 && b.Name === undefined && b.TargetRoleId === 0 && false)) {
            st.team = null;
          } else if (op === 2) {
            st.team = null;
          } else if (op === 3 || (b.TeamId && !st.team)) {
            const tid = num(b.TeamId);
            const found = st.teams.find(function (t) { return num(t.id) === tid; }) || st.team;
            if (found) {
              if (!Array.isArray(found.members)) found.members = [];
              if (found.members.indexOf(roleId) < 0) found.members.push(roleId);
              st.team = found;
              ensureTeam(s, st);
            }
          } else if (op === 4 && st.team && num(b.TargetRoleId) > 0 && num(b.TargetRoleId) !== roleId) {
            st.team.members = (st.team.members || []).filter(function (r) { return num(r) !== num(b.TargetRoleId); });
            ensureTeam(s, st);
          } else if (op === 5 && st.team) {
            const tid = num(b.TargetRoleId);
            if (tid > 0) {
              st.team.applications = (st.team.applications || []).filter(function (r) { return num(r) !== tid; });
              if ((st.team.members || []).indexOf(tid) < 0) st.team.members.push(tid);
              ensureTeam(s, st);
            }
          } else if (op === 7 && st.team && b.Name) {
            st.team.name = String(b.Name);
            ensureTeam(s, st);
          } else if (op === 8 && st.team) {
            st.team.automatic = !st.team.automatic;
            ensureTeam(s, st);
          } else if (op === 9 && st.team && num(b.TargetRoleId) > 0) {
            st.team.leaderId = num(b.TargetRoleId);
            ensureTeam(s, st);
          } else if (op === 10 && st.team) {
            st.team.automatic = !!b.Name;
            ensureTeam(s, st);
          }
          st.revision = num(st.revision, 1) + 1;
          C.save(s);
        }
        return [{ name: "SCXutianTeamOperateResp", obj: { Info: infoObj(s) } }];
      },

      CSXutianExploreReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        if (num(st.energy) <= 0) {
          return [{ name: "SCXutianExploreResp", obj: { Info: infoObj(s) } }];
        }
        const dup = idempotent(st, b.RequestId);
        if (!dup) {
          st.energy = num(st.energy) - 1;
          st.explored = true;
          if (!st.encounter) st.encounter = makeEncounter(s, st);
          st.marks = st.marks.filter(function (m) { return m && m.Encounter; });
          st.revision = num(st.revision, 1) + 1;
          C.save(s);
        }
        return [{ name: "SCXutianExploreResp", obj: { Info: infoObj(s) } }];
      },

      CSXutianStageReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        const curStage = Math.max(1, num(st.stage, 1));
        const reqStage = num(b.Stage);
        const targetStage = reqStage > 0 ? reqStage : curStage;
        if (!(num(st.energy) > 0)) {
          return [{ name: "SCXutianStageResp", obj: { Info: infoObj(s) } }];
        }
        if (targetStage > curStage + 1 || targetStage < curStage) {
          return [{ name: "SCXutianStageResp", obj: { Info: infoObj(s) } }];
        }
        if (b.UseCompass && !C.hasItem(s, 88, 1)) {
          return [{ name: "SCXutianStageResp", obj: { Info: infoObj(s) } }];
        }
        const dup = idempotent(st, b.RequestId);
        if (!dup) {
          st.stage = targetStage;
          st.energy = num(st.energy) - 1;
          if (b.UseCompass) C.consumeItem(s, 88, 1);
          st.encounter = makeEncounter(s, st);
          st.revision = num(st.revision, 1) + 1;
          C.save(s);
        }
        return [{ name: "SCXutianStageResp", obj: { Info: infoObj(s) } }];
      },

      CSXutianEncounterOperateReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        const op = num(b.Operation);
        const out = [];
        let rewards = [];
        const encId = num(b.EncounterId);
        const target = st.encounter && num(st.encounter.Id) === encId ? st.encounter
          : (st.marks.find(function (m) { return m.Encounter && num(m.Encounter.Id) === encId; }) || {}).Encounter;
        if (target && num(target.State) !== 2 && encounterHp(target) > 0) {
          if (op === 3 || op === 4) {
            // 商店兑换 / 领取型操作：每个遭遇仅允许领取一次
            rewards = C.grantItems(s, [{ ItemId: 2, ItemNum: 5 }]);
            target.State = 2;
            target.Claimed = true;
            if (st.encounter && num(st.encounter.Id) === num(target.Id)) st.encounter = null;
            st.marks = st.marks.filter(function (m) { return m.Encounter && num(m.Encounter.Id) !== num(target.Id); });
            st.revision = num(st.revision, 1) + 1;
            if (rewards.length) C.pushItems(s, out);
            C.save(s);
          } else if (num(target.AttackCount) < 5 && num(st.battleCount) < MAX_BATTLE_PER_DAY) {
            target.AttackCount = num(target.AttackCount) + 1;
            st.battleCount = num(st.battleCount) + 1;
            const dmg = Math.max(1, battlePower(s) * 10);
            damageEncounter(target, dmg);
            st.score = num(st.score) + Math.min(dmg, 100);
            if (num(target.State) === 2 || encounterHp(target) <= 0) {
              rewards = battleRewards(s, st, target);
              addLog(s, st, 1, 1, C.roleSimple(s), target, dmg);
              if (st.encounter && num(st.encounter.Id) === num(target.Id)) st.encounter = null;
              st.marks = st.marks.filter(function (m) { return m.Encounter && num(m.Encounter.Id) !== num(target.Id); });
            } else {
              addLog(s, st, 1, 0, C.roleSimple(s), target, dmg);
            }
            st.revision = num(st.revision, 1) + 1;
            if (rewards.length) C.pushItems(s, out);
            C.save(s);
          }
        }
        out.unshift({ name: "SCXutianEncounterOperateResp", obj: { Info: infoObj(s), Rewards: rewards } });
        return out;
      },

      CSXutianBattleReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        const out = [];
        if (b.Query) {
          return [{ name: "SCXutianBattleResp", obj: { Info: infoObj(s) } }];
        }
        const target = (b.Mark && b.Mark.EncounterId ? null : null) || st.encounter;
        let rewards = [];
        let outcome = null;
        if (target && (!b.EncounterId || num(b.EncounterId) === num(target.Id)) &&
            num(target.State) !== 2 && encounterHp(target) > 0 &&
            num(st.battleCount) < MAX_BATTLE_PER_DAY && num(target.AttackCount) < 5) {
          st.battleCount = num(st.battleCount) + 1;
          target.AttackCount = num(target.AttackCount) + 1;
          const dmg = Math.max(1, battlePower(s) * 12);
          damageEncounter(target, dmg);
          if (encounterHp(target) <= 0) {
            rewards = battleRewards(s, st, target);
            outcome = { Result: 1, Killed: true, Damage: dmg, RewardOwnerId: num(s.player.roleId) };
            addLog(s, st, 2, 1, C.roleSimple(s), target, dmg);
            st.encounter = null;
            st.marks = st.marks.filter(function (m) { return m.Encounter && num(m.Encounter.Id) !== num(target.Id); });
            st.pendingBattleReportId = "xutian-report-" + num(target.Id);
            if (b.Done) st.pendingBattleReportId = "";
          } else {
            addLog(s, st, 2, 0, C.roleSimple(s), target, dmg);
          }
          st.revision = num(st.revision, 1) + 1;
          if (rewards.length) C.pushItems(s, out);
          C.save(s);
        }
        out.unshift({ name: "SCXutianBattleResp", obj: { Info: infoObj(s) } });
        if (outcome) {
          out.push({
            name: "SCXutianBattleEndResp",
            obj: { Info: infoObj(s), Outcome: outcome, Rewards: rewards, ReportId: st.pendingBattleReportId || ("xutian-report-" + Date.now()) }
          });
        }
        return out;
      },

      CSXutianMarkReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        const encId = num(b.EncounterId);
        if (num(b.Operation) === 2) {
          st.marks = st.marks.filter(function (m) { return m.Encounter && num(m.Encounter.Id) !== encId; });
        } else if (st.encounter && (!encId || num(st.encounter.Id) === encId)) {
          const exists = st.marks.some(function (m) { return m.Encounter && num(m.Encounter.Id) === num(st.encounter.Id); });
          if (!exists) st.marks.push({ Owner: C.roleSimple(s), Encounter: st.encounter });
          if (st.marks.length > 20) st.marks = st.marks.slice(-20);
        }
        st.revision = num(st.revision, 1) + 1;
        C.save(s);
        return [{ name: "SCXutianMarkResp", obj: { Info: infoObj(s) } }];
      },

      CSXutianRankReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        const type = num(b.Type, 1);
        const limit = Math.max(1, Math.min(50, num(b.Limit, 20)));
        const ranked = C.rankedStates(function (x) {
          const xs = xutianState(x);
          return (type === 2 ? num(xs.stones) : num(xs.score)) * 1000 + num(xs.stage);
        }, 50);
        const ranks = ranked.slice(0, limit).map(function (x, i) {
          const xs = xutianState(x.state);
          return {
            Rank: i + 1,
            Member: memberObj(x.state, xs),
            Team: teamObj(x.state, xs, xs.team, false) || {}
          };
        });
        const selfIdx = ranked.findIndex(function (x) { return num(x.state.player.roleId) === num(s.player.roleId); });
        const selfRank = selfIdx >= 0 ? {
          Rank: selfIdx + 1,
          Member: memberObj(s, st),
          Team: teamObj(s, st, st.team, false) || {}
        } : { Rank: 1, Member: memberObj(s, st), Team: {} };
        return [{
          name: "SCXutianRankResp",
          obj: { Info: infoObj(s), Type: type, Ranks: ranks, Self: selfRank }
        }];
      },

      CSXutianLogReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        const type = num(b.Type, 1);
        const beforeId = num(b.BeforeId);
        let logs = st.logs.slice();
        if (beforeId > 0) logs = logs.filter(function (l) { return num(l.LogId) < beforeId; });
        if (type === 2) logs = logs.filter(function (l) { return num(l.Kind) === 1; });
        if (type === 3) logs = logs.filter(function (l) { return num(l.Kind) === 2; });
        const page = logs.slice(0, 20);
        return [{
          name: "SCXutianLogResp",
          obj: {
            Type: type,
            Logs: page,
            ActivityId: num(st.activityId, 1),
            PeriodStart: num(st.periodStart),
            Eof: logs.length <= page.length
          }
        }];
      },

      CSXutianBuyEnergyReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        if (num(st.buyCount) >= 5) {
          return [{ name: "SCXutianBuyEnergyResp", obj: { Info: infoObj(s) } }];
        }
        if (!C.hasItem(s, 3, 100)) {
          return [{ name: "SCXutianBuyEnergyResp", obj: { Info: infoObj(s) } }];
        }
        const dup = idempotent(st, b.RequestId);
        if (!dup) {
          if (C.consumeItem(s, 3, 100)) {
            st.energy = num(st.energy) + 5;
            st.energyLimit = Math.max(num(st.energyLimit, 10), num(st.energy));
            st.buyCount = num(st.buyCount) + 1;
            st.revision = num(st.revision, 1) + 1;
            C.save(s);
          }
        }
        return [{ name: "SCXutianBuyEnergyResp", obj: { Info: infoObj(s) } }];
      },

      CSXutianFormationReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        if (b.Save && typeof b.Save === "object" && !b.Query) {
          st.formation = {
            FairyPositions: Object.assign({}, b.Save.FairyPositions || {}),
            ArtifactPositions: Object.assign({}, b.Save.ArtifactPositions || {}),
            FaBaoSkinId: num(b.Save.FaBaoSkinId)
          };
          st.revision = num(st.revision, 1) + 1;
          C.save(s);
        }
        const formation = C.formationObj(s, 1);
        formation.FaBaoSkinId = num(st.formation.FaBaoSkinId);
        return [{ name: "SCXutianFormationResp", obj: { Info: infoObj(s), Formation: formation } }];
      },

      CSXutianRefreshReq: function (ctx, body) {
        const s = store.get();
        const st = xutianState(s);
        const b = body || {};
        if ((!st.encounter || !num(b.EncounterId) || num(st.encounter.Id) === num(b.EncounterId)) &&
            num(st.energy) > 0 && num(st.refreshCount) < MAX_REFRESH_PER_DAY) {
          st.energy = num(st.energy) - 1;
          st.encounter = makeEncounter(s, st);
          st.refreshCount = num(st.refreshCount) + 1;
          st.revision = num(st.revision, 1) + 1;
          C.save(s);
        }
        return [{ name: "SCXutianRefreshResp", obj: { Info: infoObj(s) } }];
      }
    },
    responseNames: {}
  };
};
