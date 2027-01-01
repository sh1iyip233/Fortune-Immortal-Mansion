"use strict";
/* 编队 / 战前布阵 / 战斗队列 / PVP 与关卡章节奖励 */

const battleStage = require("./battle_stage");

module.exports = function createBattleHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function fairyPb(s, f) {
    const list = api.fairyListObj(s);
    return list.find(function (x) { return num(x.CfgId) === num(f.cfgId); }) || list[0] || {};
  }

  function formationRec(s, type) {
    const fs = C.formationsState(s);
    const key = String(num(type, 1) || 1);
    if (!fs.byType[key]) {
      fs.byType[key] = {
        type: num(type, 1) || 1,
        positions: {},
        artifacts: {},
        faBaoSkinId: 0,
        autoBarrenZoneWar: false,
        armyStatus: 0
      };
    }
    const rec = fs.byType[key];
    if (!rec.positions || typeof rec.positions !== "object") rec.positions = {};
    if (!rec.artifacts || typeof rec.artifacts !== "object") rec.artifacts = {};
    // 首次查询时用当前仙友填充默认站位（1..5）。
    if (!Object.keys(rec.positions).length) {
      (s.fairies || []).slice(0, 5).forEach(function (f, i) {
        rec.positions[String(i + 1)] = num(f.cfgId);
      });
    }
    return rec;
  }

  function formationObj(s, type) {
    const rec = formationRec(s, type);
    const positions = {};
    Object.keys(rec.positions || {}).forEach(function (pos) {
      const pid = num(rec.positions[pos]);
      if (!(pid > 0)) return;
      const f = (s.fairies || []).find(function (x) { return num(x.cfgId) === pid; });
      if (!f) return;
      positions[num(pos)] = fairyPb(s, f);
    });
    return {
      BattleFormationType: num(rec.type, type),
      Positions: positions,
      SlgCombatPowerWithSoldiers: Math.round(api.playerCombatScore(s)),
      MaxSoldiers: { 1: 1000 },
      ArmyStatus: num(rec.armyStatus),
      BestSoldiers: { 1: 1000 },
      Artifacts: rec.artifacts || {},
      FaBaoSkinId: num(rec.faBaoSkinId),
      AutoBarrenZoneWar: !!rec.autoBarrenZoneWar
    };
  }

  function movePositions(s, type, toPos) {
    const rec = formationRec(s, type);
    const map = toPos && typeof toPos === "object" ? toPos : {};
    const next = {};
    Object.keys(map).forEach(function (from) {
      const to = num(map[from]);
      const f = rec.positions[String(from)];
      if (f && to > 0) next[String(to)] = f;
    });
    // 保留没有被移动的站位。
    Object.keys(rec.positions).forEach(function (pos) {
      if (Object.prototype.hasOwnProperty.call(map, String(pos))) return;
      const to = num(map[pos]);
      // 如果该位置的目标被别人占了则跳过，避免覆盖
      if (map[pos] && next[String(to)]) return;
      next[String(pos)] = rec.positions[pos];
    });
    rec.positions = next;
  }

  function ensureDujieLocal(s) { return C.dujieState(s); }

  // ---------- FightQueue helpers ----------
  function queueCombat(s, rec) {
    const ids = Array.isArray(rec.fairies) ? rec.fairies.map(num).filter(function (n) { return n > 0; }) : [];
    const owned = (s.fairies || []).filter(function (f) { return ids.indexOf(num(f.cfgId)) >= 0; });
    const base = Math.max(1, Math.round(api.playerCombatScore(s)));
    return Math.max(1, Math.round(base * (owned.length ? Math.max(0.5, owned.length) : 0.5)));
  }

  function queueRecord(s, queueId) {
    const fq = C.fightQueueState(s);
    const key = String(num(queueId));
    let rec = fq.queues[key];
    if (!rec) {
      const id = num(queueId) || num(fq.nextQueueId, 1) || 1;
      fq.nextQueueId = Math.max(num(fq.nextQueueId, 1), id + 1);
      rec = {
        queueId: id,
        fairies: (s.fairies || []).slice(0, 5).map(function (f) { return num(f.cfgId); }),
        soldiers: {},
        sutraIds: [],
        status: 1,
        startAt: Date.now(),
        endAt: Date.now() + 60 * 1000,
        targetX: 0,
        targetY: 0,
        armyType: 0
      };
      fq.queues[String(id)] = rec;
    }
    return rec;
  }

  function fairyInfoStruct(s, f) {
    const cfg = api.fairyCfgById ? api.fairyCfgById(f.cfgId) : {};
    const lv = num(f.level, 1);
    return {
      Id: num(f.cfgId),
      Lvl: lv,
      StarSmallLvl: num(f.starStage),
      StarBigLvl: num(f.star),
      Gears: [],
      HonorLvl: num(f.honorLvl),
      FightPower: Math.round(api.playerCombatScore(s) / Math.max(1, (s.fairies || []).length)),
      FairyRealm: num(f.realm, 1),
      FairyTalent: num(f.talentTree),
      CurrentCamp: num(f.camp),
      _cfg: cfg
    };
  }

  function queueImage(s, rec) {
    const fairies = (Array.isArray(rec.fairies) ? rec.fairies : []).map(function (cid) {
      const f = (s.fairies || []).find(function (x) { return num(x.cfgId) === num(cid); });
      if (!f) return null;
      const info = fairyInfoStruct(s, f);
      delete info._cfg;
      return info;
    }).filter(Boolean);
    return {
      QueueId: num(rec.queueId),
      Fairys: fairies,
      AvgSoldierLvl: 1,
      BattleStatus: num(rec.status),
      Combat: num(rec.combat) || queueCombat(s, rec),
      CurrentCombat: num(rec.combat) || queueCombat(s, rec),
      SoldierLimit: 1000,
      OrgFairySoldiers: {},
      CurrFairySoldiers: {}
    };
  }

  function editorInfo(s, rec) {
    return {
      QueueId: num(rec.queueId),
      FairyIds: Array.isArray(rec.fairies) ? rec.fairies.map(num) : [],
      Soldiers: rec.soldiers || {},
      SutraIds: Array.isArray(rec.sutraIds) ? rec.sutraIds.map(num) : [],
      AvgSoldierLvl: 1,
      BattleStatus: num(rec.status),
      Combat: num(rec.combat) || queueCombat(s, rec),
      SoldierLimit: 1000,
      Name: s.player.name || ""
    };
  }

  function applyQueuePayload(s, rec, body) {
    if (body && Array.isArray(body.FairyIds) && body.FairyIds.length) {
      rec.fairies = body.FairyIds.map(num).filter(function (n) { return n > 0; });
    }
    if (body && Array.isArray(body.SutraIds)) rec.sutraIds = body.SutraIds.map(num);
    if (body && body.Soldiers && typeof body.Soldiers === "object") rec.soldiers = body.Soldiers;
    if (body && body.FairySoldiers && typeof body.FairySoldiers === "object") rec.soldiers = body.FairySoldiers;
    if (body && num(body.TargetX) >= 0) rec.targetX = num(body.TargetX);
    if (body && num(body.TargetY) >= 0) rec.targetY = num(body.TargetY);
    if (body && num(body.ArmyType) >= 0) rec.armyType = num(body.ArmyType);
    rec.combat = queueCombat(s, rec);
    return rec;
  }

  function chapterRows(chapterId) {
    return C.table("barrier_tbbarrier").filter(function (r) { return num(r.chapterId) === num(chapterId); });
  }

  function buildSimulateBattle(s, stageId, battleType) {
    const bundle = typeof api.pveStageBattleBundle === "function" ? api.pveStageBattleBundle(s, stageId) : null;
    const attacker = bundle ? bundle.attacker : { RoleID: num(s.player.roleId), Name: s.player.name || "宗主", Combat: Math.round(api.playerCombatScore(s)), BattleFairyList: [], QueueProps: api.rolePropsObj(s) };
    const defender = bundle ? bundle.defender : { RoleID: 0, Name: "邪修", Combat: 1000, BattleFairyList: [], QueueProps: {} };
    const win = num(attacker.Combat) >= num(defender.Combat);
    const reportId = "sim-" + num(battleType) + "-" + num(stageId) + "-" + num(s.player.roleId) + "-" + Date.now();
    const battle = {
      Attacker: attacker,
      Defender: defender,
      RandomSeed: 1,
      ReportUniqueId: reportId,
      MonsterGroupId: bundle ? num(bundle.monsterGroupId) : 0,
      SceneId: bundle ? num(bundle.sceneId) : 100,
      BattleRound: 0,
      SkillPause: false,
      SceneBuffers: []
    };
    return {
      battle: battle,
      reportId: reportId,
      winTeamId: win ? 1 : 2,
      errorCode: 0
    };
  }

  return {
    formationObj: formationObj,
    fightQueueQueryObj: function (s) {
      const fq = C.fightQueueState(s);
      const keys = Object.keys(fq.queues);
      return {
        RoleId: num(s.player.roleId),
        QueueInfos: keys.map(function (k) { return fq.queues[k]; }).filter(Boolean).map(function (rec) {
          return queueImage(s, rec);
        })
      };
    },
    handlers: {
      // ================= 战前布阵 =================
      CSBattleFormationQuery: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.BattleFormationType, 1) || 1;
        return [
          { name: "SCBattleFormationQuery", obj: {} },
          { name: "SCBattleFormation", obj: { Formation: formationObj(s, type) } }
        ];
      },

      CSBattleFormationMovePos: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.BattleFormationType, 1) || 1;
        movePositions(s, type, body && body.ToPos);
        store.save();
        return [
          { name: "SCBattleFormationMovePos", obj: {} },
          { name: "SCBattleFormation", obj: { Formation: formationObj(s, type) } }
        ];
      },

      CSBattleFormationMoveFbPos: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.BattleFormationType, 1) || 1;
        const rec = formationRec(s, type);
        rec.faBaoSkinId = num(body && body.SkinId);
        store.save();
        return [
          { name: "SCBattleFormationMoveFbPos", obj: {} },
          { name: "SCBattleFormation", obj: { Formation: formationObj(s, type) } }
        ];
      },

      CSBattleFormationMoveAfPos: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.BattleFormationType, 1) || 1;
        const rec = formationRec(s, type);
        rec.artifacts = (body && body.ToPos) || {};
        store.save();
        return [
          { name: "SCBattleFormationMoveAfPos", obj: {} },
          { name: "SCBattleFormation", obj: { Formation: formationObj(s, type) } }
        ];
      },

      CSBattleFormationSlgQuery1: function (ctx, body) {
        const s = store.get();
        const types = Array.isArray(body && body.BattleFormationTypies) && body.BattleFormationTypies.length
          ? body.BattleFormationTypies.map(num)
          : [1, 2, 3, 4, 5];
        return [{
          name: "SCBattleFormationSlgQuery1",
          obj: {
            Formations: types.map(function (t) { return formationObj(s, t); }),
            BattleFieldType: num(body && body.BattleFieldType)
          }
        }];
      },

      CSBattleFormationSlgQueryDefence: function (ctx, body) {
        const s = store.get();
        const fs = C.formationsState(s);
        const formations = {};
        for (let i = 1; i <= 5; i++) formations[i] = formationObj(s, i);
        const inDefence = {};
        for (let i = 1; i <= 5; i++) inDefence[i] = fs.inDefence[String(i)] !== false;
        return [{
          name: "SCBattleFormationSlgQueryDefence",
          obj: {
            Formations: formations,
            DefenseOrder: fs.defenceOrder.map(num),
            IsInDefense: inDefence,
            BattleFieldType: num(body && body.BattleFieldType),
            IsForbidOfflineRally: fs.forbidOffline || {}
          }
        }];
      },

      CSBattleFormationSlgChangeDefence: function (ctx, body) {
        const s = store.get();
        const fs = C.formationsState(s);
        if (Array.isArray(body && body.DefenseOrder) && body.DefenseOrder.length) {
          fs.defenceOrder = body.DefenseOrder.map(num);
        }
        if (body && body.IsInDefense && typeof body.IsInDefense === "object") {
          const inDefence = {};
          Object.keys(body.IsInDefense).forEach(function (k) { inDefence[String(k)] = !!body.IsInDefense[k]; });
          fs.inDefence = inDefence;
        }
        store.save();
        return [{
          name: "SCBattleFormationSlgChangeDefence",
          obj: {
            Formations: (function () {
              const o = {};
              for (let i = 1; i <= 5; i++) o[i] = formationObj(s, i);
              return o;
            })(),
            DefenseOrder: fs.defenceOrder.map(num),
            IsInDefense: (function () {
              const o = {};
              for (let i = 1; i <= 5; i++) o[i] = fs.inDefence[String(i)] !== false;
              return o;
            })(),
            BattleFieldType: num(body && body.BattleFieldType)
          }
        }];
      },

      CSBattleFormationSetJoinOfflineReq: function (ctx, body) {
        const s = store.get();
        const fs = C.formationsState(s);
        const map = (body && body.IsForbidOffline) || {};
        const forbid = {};
        Object.keys(map).forEach(function (k) { forbid[String(k)] = !!map[k]; });
        fs.forbidOffline = forbid;
        fs.disableAutoJoinNormalRallyNpc = !!(body && body.DisableAutoJoinNormalRallyNpc);
        fs.disableAutoJoinSpecialRallyNpc = !!(body && body.DisableAutoJoinSpecialRallyNpc);
        fs.allowAutoRallyWhenHospitalLow = !!(body && body.AllowAutoRallyWhenHospitalLow);
        fs.disableAutoJoinFrostSuanniRallyNpc = !!(body && body.DisableAutoJoinFrostSuanniRallyNpc);
        store.save();
        return [{
          name: "SCBattleFormationSetJoinOfflineResp",
          obj: {
            IsForbidOffline: fs.forbidOffline,
            DisableAutoJoinNormalRallyNpc: fs.disableAutoJoinNormalRallyNpc,
            DisableAutoJoinSpecialRallyNpc: fs.disableAutoJoinSpecialRallyNpc,
            AllowAutoRallyWhenHospitalLow: fs.allowAutoRallyWhenHospitalLow,
            DisableAutoJoinFrostSuanniRallyNpc: fs.disableAutoJoinFrostSuanniRallyNpc
          }
        }];
      },

      CSBattleFormationSlgMovePos: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.BattleFormationType, 1) || 1;
        movePositions(s, type, body && body.ToPos);
        store.save();
        return [{
          name: "SCBattleFormationSlgMovePos",
          obj: {
            BattleFormationType: type,
            Formations: [formationObj(s, type)],
            BattleFieldType: num(body && body.BattleFieldType)
          }
        }];
      },

      CSBattleFormationSlgMoveFbPos: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.BattleFormationType, 1) || 1;
        const rec = formationRec(s, type);
        rec.faBaoSkinId = num(body && body.SkinId);
        store.save();
        return [
          { name: "SCBattleFormationSlgMoveFbPos", obj: {} },
          { name: "SCBattleFormationSlgMovePos", obj: { BattleFormationType: type, Formations: [formationObj(s, type)], BattleFieldType: num(body && body.BattleFieldType) } }
        ];
      },

      CSBattleFormationSlgMoveAfPos: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.BattleFormationType, 1) || 1;
        const rec = formationRec(s, type);
        rec.artifacts = body && body.ToPos || {};
        store.save();
        return [
          { name: "SCBattleFormationSlgMoveAfPos", obj: {} },
          { name: "SCBattleFormationSlgMovePos", obj: { BattleFormationType: type, Formations: [formationObj(s, type)], BattleFieldType: num(body && body.BattleFieldType) } }
        ];
      },

      CSBattleFormationSlgMovePosMulti: function (ctx, body) {
        const s = store.get();
        const reqs = Array.isArray(body && body.CSBattleFormationSlgMovePos) ? body.CSBattleFormationSlgMovePos : [];
        const out = [];
        const formed = [];
        reqs.forEach(function (req) {
          const type = num(req && req.BattleFormationType, 1) || 1;
          movePositions(s, type, req && req.ToPos);
          formed.push({ BattleFormationType: type, Formations: [formationObj(s, type)], BattleFieldType: num(req && req.BattleFieldType) });
        });
        if (formed.length) store.save();
        out.push({ name: "SCBattleFormationSlgMovePosMulti", obj: { SCBattleFormationSlgMovePos: formed } });
        return out;
      },

      CSBattleFormationSlgMoveFbPosMulti: function (ctx, body) {
        const s = store.get();
        const reqs = Array.isArray(body && body.Reqs) ? body.Reqs : [];
        reqs.forEach(function (req) {
          const rec = formationRec(s, num(req && req.BattleFormationType, 1) || 1);
          rec.faBaoSkinId = num(req && req.SkinId);
        });
        if (reqs.length) store.save();
        return [{ name: "SCBattleFormationSlgMoveFbPosMulti", obj: {} }];
      },

      CSBattleFormationSlgMoveAfPosMulti: function (ctx, body) {
        const s = store.get();
        const reqs = Array.isArray(body && body.CSBattleFormationSlgMoveAfPos) ? body.CSBattleFormationSlgMoveAfPos : [];
        reqs.forEach(function (req) {
          const rec = formationRec(s, num(req && req.BattleFormationType, 1) || 1);
          rec.artifacts = req && req.ToPos || {};
        });
        if (reqs.length) store.save();
        return [{ name: "SCBattleFormationSlgMoveAfPosMulti", obj: {} }];
      },

      CSSyncBattleFormationReq: function (ctx, body) {
        const s = store.get();
        const from = num(body && body.FromBattleFormation, 1) || 1;
        const to = num(body && body.ToBattleFormation, 1) || 1;
        const src = formationRec(s, from);
        const dst = formationRec(s, to);
        dst.positions = Object.assign({}, src.positions);
        dst.artifacts = Object.assign({}, src.artifacts);
        dst.faBaoSkinId = src.faBaoSkinId;
        store.save();
        const out = [];
        for (let i = 1; i <= 5; i++) out.push(formationObj(s, i));
        return [{ name: "SCSyncBattleFormationResp", obj: { Formations: out, BattleFieldType: 0, SyncTypeInt: 0 } }];
      },

      // ================= 战斗队列 =================
      CSFightQueueQueryReq: function (ctx, body) {
        const s = store.get();
        const fq = C.fightQueueState(s);
        const ids = Array.isArray(body && body.QueueIds) ? body.QueueIds.map(num) : [];
        const keys = ids.length ? ids.map(String) : Object.keys(fq.queues);
        return [{
          name: "SCFightQueueQueryResp",
          obj: {
            RoleId: s.player.roleId,
            QueueInfos: keys.map(function (k) { return fq.queues[k]; }).filter(Boolean).map(function (rec) { return queueImage(s, rec); })
          }
        }];
      },

      CSFightQueueRoleInfoReq: function (ctx, body) {
        const s = store.get();
        const fq = C.fightQueueState(s);
        const queues = Object.keys(fq.queues).map(function (k) { return fq.queues[k]; }).filter(Boolean);
        const editorRec = {
          queueId: 0,
          fairies: (fq.editor.fairies && fq.editor.fairies.length ? fq.editor.fairies : (s.fairies || []).slice(0, 5).map(function (f) { return num(f.cfgId); })),
          soldiers: fq.editor.soldiers || {},
          sutraIds: fq.editor.sutraIds || [],
          status: 0
        };
        return [{
          name: "SCFightQueueRoleInfoResp",
          obj: {
            RoleId: s.player.roleId,
            QueueInfos: queues.map(function (rec) { return queueImage(s, rec); }),
            EditorInfos: [editorInfo(s, editorRec)]
          }
        }];
      },

      CSFightQueueGoToBattleReq: function (ctx, body) {
        const s = store.get();
        const fq = C.fightQueueState(s);
        const qid = num(body && body.QueueId) || num(fq.nextQueueId, 1) || 1;
        const rec = queueRecord(s, qid);
        if (body && Array.isArray(body.FairyIds) && body.FairyIds.length) {
          fq.editor.fairies = body.FairyIds.map(num);
          fq.editor.sutraIds = Array.isArray(body.SutraIds) ? body.SutraIds.map(num) : fq.editor.sutraIds;
        } else if (!rec.fairies.length) {
          rec.fairies = (s.fairies || []).slice(0, 5).map(function (f) { return num(f.cfgId); });
        }
        if (!Array.isArray(rec.fairies) || !rec.fairies.length) {
          rec.fairies = (s.fairies || []).slice(0, 5).map(function (f) { return num(f.cfgId); });
        }
        applyQueuePayload(s, rec, body);
        rec.status = 1;
        rec.startAt = Date.now();
        rec.endAt = Date.now() + 5 * 60 * 1000;
        store.save();
        return [{
          name: "SCFightQueueGoToBattleResp",
          obj: { RoleId: s.player.roleId, RoleInfo: queueImage(s, rec) }
        }];
      },

      CSFightQueueGMStartReq: function (ctx, body) {
        const s = store.get();
        const fq = C.fightQueueState(s);
        const qid = num(body && body.QueueId) || num(fq.nextQueueId, 1) || 1;
        const rec = queueRecord(s, qid);
        applyQueuePayload(s, rec, body);
        rec.status = 1;
        rec.startAt = Date.now();
        rec.endAt = Date.now() + 5 * 60 * 1000;
        rec.pvp = !!body.isPVP;
        rec.enemyId = num(body.enemyId);
        rec.enemyQueueId = num(body.enemyQueueId);
        rec.monsterId = num(body.SlgMosnsterId);
        rec.posX = num(body.PosX);
        rec.posY = num(body.PosY);
        store.save();
        return [{
          name: "SCFightQueueGMStartResp",
          obj: { RoleId: s.player.roleId, ReqIndex: num(body && body.ReqIndex) }
        }];
      },

      CSFightQueueGMGoToBattleReq: function (ctx, body) {
        const s = store.get();
        const fq = C.fightQueueState(s);
        const qid = num(body && body.QueueId) || num(fq.nextQueueId, 1) || 1;
        const rec = queueRecord(s, qid);
        applyQueuePayload(s, rec, body);
        rec.status = 1;
        rec.startAt = Date.now();
        rec.endAt = Date.now() + 5 * 60 * 1000;
        store.save();
        return [{
          name: "SCFightQueueGMGoToBattleResp",
          obj: { RoleId: s.player.roleId, ReqIndex: num(body && body.ReqIndex), RoleInfo: queueImage(s, rec) }
        }];
      },

      CSFightQueueSpeedUpReq: function (ctx, body) {
        const s = store.get();
        const fq = C.fightQueueState(s);
        const qid = num(body && body.QueueId);
        const rec = fq.queues[String(qid)];
        const useItemId = num(body && body.UseItemId);
        if (rec) {
          if (useItemId > 0 && C.hasItem(s, useItemId, 1)) C.consumeItem(s, useItemId, 1);
          rec.endAt = Date.now();
          store.save();
        }
        return [
          { name: "SCFightQueueSpeedUpResp", obj: {} },
          { name: "SCFightQueueQueryResp", obj: { RoleId: s.player.roleId, QueueInfos: rec ? [queueImage(s, rec)] : [] } }
        ];
      },

      CSFightQueueRecallReq: function (ctx, body) {
        const s = store.get();
        const fq = C.fightQueueState(s);
        const qid = num(body && body.QueueId);
        const rec = fq.queues[String(qid)];
        const useItemId = num(body && body.UseItemId);
        if (rec) {
          if (useItemId > 0 && C.hasItem(s, useItemId, 1)) C.consumeItem(s, useItemId, 1);
          rec.status = 0;
          rec.recalled = true;
          store.save();
        }
        return [
          { name: "SCFightQueueRecallResp", obj: {} },
          { name: "SCFightQueueQueryResp", obj: { RoleId: s.player.roleId, QueueInfos: rec ? [queueImage(s, rec)] : [] } }
        ];
      },

      CSFightQueueRecalculateCombatReq: function (ctx, body) {
        const s = store.get();
        const qid = num(body && body.QueueId);
        const rec = queueRecord(s, qid);
        applyQueuePayload(s, rec, body);
        store.save();
        return [{
          name: "SCFightQueueRecalculateCombatResp",
          obj: {
            RoleId: s.player.roleId,
            RoleInfo: queueImage(s, rec),
            RPGPropSource: {},
            SLGPropSource: {}
          }
        }];
      },

      CSFightQueueAddSutraIdsReq: function (ctx, body) {
        const s = store.get();
        const qid = num(body && body.QueueId);
        const rec = queueRecord(s, qid);
        const ids = Array.isArray(body && body.SutraIds) ? body.SutraIds.map(num).filter(function (n) { return n > 0; }) : [];
        rec.sutraIds = ids;
        C.fightQueueState(s).editor.sutraIds = ids;
        store.save();
        return [{
          name: "SCFightQueueAddSutraIdsResp",
          obj: { RoleId: s.player.roleId, RoleInfo: editorInfo(s, rec) }
        }];
      },

      CSSetFightQueueEditorReq: function (ctx, body) {
        const s = store.get();
        const fq = C.fightQueueState(s);
        if (body && Array.isArray(body.FairyIds)) fq.editor.fairies = body.FairyIds.map(num);
        if (body && Array.isArray(body.SutraIds)) fq.editor.sutraIds = body.SutraIds.map(num);
        if (body && body.Soldiers) fq.editor.soldiers = body.Soldiers;
        store.save();
        return [{
          name: "SCSetFightQueueEditorResp",
          obj: { RoleId: s.player.roleId }
        }];
      },

      // ================= PVP / 模拟战 / 章节奖励 =================
      CSBattlePVPStartReq: function (ctx, body) {
        const s = store.get();
        const enemyId = num(body && body.EnemyId);
        const battleType = num(body && body.BattleTypeId, 1) || 1;
        const stageId = enemyId > 0 ? enemyId : 1001;
        const sim = buildSimulateBattle(s, stageId, battleType);
        const attacker = sim.battle.Attacker;
        const defender = Object.assign({}, sim.battle.Defender, {
          RoleID: enemyId > 0 ? enemyId : 990001,
          Name: enemyId > 0 ? ("道友" + enemyId) : "试炼对手",
          ServerID: num(s.player.serverId, 1)
        });
        const nowMs = Date.now();
        s.battle = s.battle || { open: true, stage: 1001, pass: 0 };
        s.battle.pending = {
          stageId: stageId,
          battleType: battleType,
          reqIndex: num(body && body.ReqIndex),
          reportId: sim.reportId,
          seed: 1,
          createdAt: nowMs,
          pvp: true,
          enemyId: enemyId
        };
        store.save();
        return [{
          name: "SCBattleStartResp",
          obj: {
            RoleId: s.player.roleId,
            BattleType: battleType,
            BattleId: stageId,
            ReqIndex: num(body && body.ReqIndex),
            Query: !!(body && body.Query),
            BattleV2: {
              Attacker: attacker,
              Defender: defender,
              RandomSeed: 1,
              ReportUniqueId: sim.reportId,
              MonsterGroupId: 0,
              SceneId: sim.battle.SceneId,
              BattleRound: 0,
              SkillPause: !!(body && body.SkillPause),
              SceneBuffers: []
            }
          }
        }];
      },

      CSBattleStageSimulateBattleReq: function (ctx, body) {
        const s = store.get();
        const stageId = num(body && body.BattleStageId) || (s.battle && num(s.battle.stage)) || 1001;
        const battleType = num(body && body.BattleTypeId, 1) || 1;
        const reqIndex = num(body && body.ReqIndex);
        const sim = buildSimulateBattle(s, stageId, battleType);
        const details = typeof api.buildFightDetailsV2 === "function"
          ? api.buildFightDetailsV2(s, sim.battle, {
              win: sim.winTeamId === 1,
              seed: 1,
              reportId: sim.reportId,
              battleType: battleType,
              stageId: stageId,
              monsterGroupId: sim.battle.MonsterGroupId
            })
          : {
              Attacker: { FairysDetail: [], FaBaosDetail: [], SutraDetail: [], totalDamage: 1 },
              Defender: { FairysDetail: [], FaBaosDetail: [], SutraDetail: [], totalDamage: 1 },
              FightTime: 12,
              comment: 0,
              cpPressInfo: 0,
              failreason: 0
            };
        const resp = {
          Battle: sim.battle,
          WinTeamId: sim.winTeamId,
          Details: details,
          Params: [],
          Version: "4.6.3.0",
          ErrorCode: sim.errorCode,
          BattleType: battleType,
          BattleId: stageId
        };
        return [{
          name: "SCBattleStageSimulateBattleResp",
          obj: {
            resp: resp,
            BattleStageId: stageId,
            BattleTypeId: battleType,
            ReqIndex: reqIndex,
            ErrorCode: sim.errorCode
          }
        }];
      },

      CSBattleStageBattleBackgroundReq: function (ctx, body) {
        const s = store.get();
        const battleType = num(body && body.BattleTypeId, 1) || 1;
        const b = battleStage.ensureBattle(s);
        const stageId = num(body && body.BattleStageId) || num(b.stage, 1001) || 1001;
        const reqIndex = num(body && body.ReqIndex);
        const lookupBarrier = function (id) {
          return (C.config && typeof C.config.barrierRow === "function")
            ? C.config.barrierRow(id)
            : (C.table("barrier_tbbarrier").find(function (r) { return num(r && r.id) === id; }) || null);
        };
        const row = lookupBarrier(stageId);
        const prevPass = num(b.pass, 0);
        let nextStage = 1001;
        if (prevPass > 0) {
          const passRow = lookupBarrier(prevPass);
          nextStage = num(passRow && passRow.nextId) || (prevPass + 1);
        }
        const unlocked = !!row && stageId >= 1001 && stageId <= nextStage;
        // 仅处理主线讨伐（main_stage=1）且已解锁的合法关卡；其他情况不推进/不污染状态，
        // 返回 ErrorCode 0 + WinTeamId 2 让客户端 BattleAutoFight 体面 Stop。
        if (battleType !== 1 || !unlocked) {
          const fallbackBattle = {
            Attacker: {
              RoleID: num(s.player && s.player.roleId),
              Name: (s.player && s.player.name) || "宗主",
              Combat: Math.round(api.playerCombatScore(s)),
              BattleFairyList: [],
              QueueProps: typeof api.rolePropsObj === "function" ? api.rolePropsObj(s) : {}
            },
            Defender: { RoleID: 0, Name: "邪修", Combat: 1, BattleFairyList: [], QueueProps: {} },
            RandomSeed: 1,
            ReportUniqueId: "bg-stop-" + battleType + "-" + stageId + "-" + num(s.player && s.player.roleId),
            MonsterGroupId: 0,
            SceneId: 100,
            BattleRound: 0,
            SkillPause: false,
            SceneBuffers: []
          };
          return [{
            name: "SCBattleStageBattleBackgroundResp",
            obj: {
              resp: {
                Battle: fallbackBattle,
                WinTeamId: 2,
                Details: {
                  Attacker: { FairysDetail: [], FaBaosDetail: [], SutraDetail: [], totalDamage: 1 },
                  Defender: { FairysDetail: [], FaBaosDetail: [], SutraDetail: [], totalDamage: 1 },
                  FightTime: 0,
                  comment: 0,
                  cpPressInfo: 0,
                  failreason: 0
                },
                Params: [],
                Version: "4.6.3.0",
                ErrorCode: 0,
                BattleType: battleType,
                BattleId: stageId
              },
              BattleStageId: stageId,
              BattleTypeId: battleType,
              ReqIndex: reqIndex,
              BattleStageInfo: typeof api.battleStageObj === "function" ? api.battleStageObj(s) : {},
              ErrorCode: 0
            }
          }];
        }
        const sim = buildSimulateBattle(s, stageId, battleType);
        const details = typeof api.buildFightDetailsV2 === "function"
          ? api.buildFightDetailsV2(s, sim.battle, {
              win: sim.winTeamId === 1,
              seed: 1,
              reportId: sim.reportId,
              battleType: battleType,
              stageId: stageId,
              monsterGroupId: sim.battle.MonsterGroupId
            })
          : {
              Attacker: { FairysDetail: [], FaBaosDetail: [], SutraDetail: [], totalDamage: 1 },
              Defender: { FairysDetail: [], FaBaosDetail: [], SutraDetail: [], totalDamage: 1 },
              FightTime: 12,
              comment: 0,
              cpPressInfo: 0,
              failreason: 0
            };
        if (sim.winTeamId === 1 && stageId > prevPass) {
          const passNow = Date.now();
          const wasStarted = battleStage.isHookStarted(s);
          const prevStageId = num(b.stage, 1001) || 1001;
          battleStage.advanceOnPass(s, {
            wasStarted: wasStarted,
            prevStageId: prevStageId,
            passedStageId: stageId,
            nextStageId: num(row && row.nextId) || (stageId + 1),
            now: passNow
          });
          if (!Array.isArray(b.hookPassedIds[battleType])) b.hookPassedIds[battleType] = [];
          if (b.hookPassedIds[battleType].indexOf(stageId) < 0) {
            b.hookPassedIds[battleType].push(stageId);
          }
          if (!(num(b.hookStartTime[battleType], 0) > 0)) {
            b.hookStartTime[battleType] = Date.now();
          }
          if (typeof api.evaluateTasks === "function") api.evaluateTasks(s);
          store.save();
        }
        const resp = {
          Battle: sim.battle,
          WinTeamId: sim.winTeamId,
          Details: details,
          Params: [],
          Version: "4.6.3.0",
          ErrorCode: sim.errorCode,
          BattleType: battleType,
          BattleId: stageId
        };
        return [{
          name: "SCBattleStageBattleBackgroundResp",
          obj: {
            resp: resp,
            BattleStageId: stageId,
            BattleTypeId: battleType,
            ReqIndex: reqIndex,
            BattleStageInfo: typeof api.battleStageObj === "function" ? api.battleStageObj(s) : {},
            ErrorCode: sim.errorCode
          }
        }];
      },

      CSGetBattleStageChapterRewardReq: function (ctx, body) {
        const s = store.get();
        const chapterId = num(body && body.ChapterId) || 1;
        const chapter = C.table("barrier_tbchapter").find(function (r) { return num(r.id) === chapterId; }) || null;
        const rows = chapterRows(chapterId);
        const pass = num(s.battle && s.battle.pass);
        if (!s.battle) s.battle = { open: false, stage: 1001, pass: 0 };
        if (!s.battle.chapterRewarded || typeof s.battle.chapterRewarded !== "object") s.battle.chapterRewarded = {};
        const maxId = rows.reduce(function (m, r) { return Math.max(m, num(r.id)); }, 0);
        const completed = rows.length > 0 && pass >= maxId;
        let rewards = [];
        if (chapter && completed && !s.battle.chapterRewarded[String(chapterId)]) {
          rewards = C.pairListToItems(chapter.rewards);
          C.grantItems(s, rewards);
          s.battle.chapterRewarded[String(chapterId)] = true;
          s.battle.receivedMaxChapterId = Math.max(num(s.battle.receivedMaxChapterId), chapterId);
          api.evaluateTasks(s);
          store.save();
        }
        const out = [{
          name: "SCGetBattleStageChapterRewardResp",
          obj: { ChapterId: chapterId, Rewards: rewards }
        }];
        if (rewards.length) C.pushItems(s, out);
        return out;
      },

      CSBattleStageGetPassedBattleRewardReq: function (ctx, body) {
        const s = store.get();
        const battleType = num(body && body.BattleTypeId, 1) || 1;
        const b = battleStage.ensureBattle(s);
        if (!b.passedRewarded || typeof b.passedRewarded !== "object" || Array.isArray(b.passedRewarded)) {
          b.passedRewarded = {};
        }
        const rawPending = Array.isArray(b.hookPassedIds[battleType]) ? b.hookPassedIds[battleType] : [];
        const seen = new Set();
        const pendingIds = [];
        rawPending.forEach(function (v) {
          const id = Math.floor(num(v, 0));
          if (id > 0 && !seen.has(id)) {
            seen.add(id);
            pendingIds.push(id);
          }
        });
        pendingIds.sort(function (a, c) { return a - c; });

        const claimedPassedIds = [];
        const rewards = [];
        let dirty = false;
        if (pendingIds.length) {
          const rowById = {};
          if (battleType === 1) {
            C.table("barrier_tbbarrier").forEach(function (r) {
              const id = Math.floor(num(r && r.id, 0));
              if (id > 0) rowById[id] = r;
            });
          }
          pendingIds.forEach(function (id) {
            const key = battleType + ":" + id;
            if (b.passedRewarded[key]) return;
            b.passedRewarded[key] = true;
            claimedPassedIds.push(id);
            if (battleType === 1 && rowById[id]) {
              const reward = C.pairListToItems(rowById[id].rewards || []);
              C.grantItems(s, reward, rewards);
            }
          });
          dirty = true;
        }

        let totalFightTime = 0;
        if (b.hookStartTime && typeof b.hookStartTime === "object") {
          const startedAt = Math.floor(num(b.hookStartTime[battleType], 0));
          if (startedAt > 0) {
            if (claimedPassedIds.length > 0) {
              const nowMs = Date.now();
              const elapsed = nowMs > startedAt ? Math.floor(nowMs - startedAt) : 0;
              totalFightTime = Math.max(0, Math.min(2147483647, elapsed));
            }
            delete b.hookStartTime[battleType];
            dirty = true;
          }
        }

        // 先清空待领队列再构造 BattleStageInfo，保证响应中的 PassedIds 不含已领关卡。
        if (Object.prototype.hasOwnProperty.call(b.hookPassedIds, battleType)) {
          delete b.hookPassedIds[battleType];
          dirty = true;
        }

        if (rewards.length) {
          // 合并重复道具，避免响应里出现大量同 ID 小项。
          const merged = {};
          rewards.forEach(function (it) { merged[it.ItemId] = (merged[it.ItemId] || 0) + it.ItemNum; });
          rewards.length = 0;
          Object.keys(merged).forEach(function (k) { rewards.push({ ItemId: Number(k), ItemNum: merged[k] }); });
          api.evaluateTasks(s);
          dirty = true;
        }
        if (dirty) store.save();

        const info = typeof api.battleStageObj === "function" ? api.battleStageObj(s) : {};
        const out = [{
          name: "SCBattleStageGetPassedBattleRewardResp",
          obj: {
            BattleTypeId: battleType,
            BattleStageInfo: info,
            PassedStageIds: { BattleStageId: claimedPassedIds },
            Rewards: rewards,
            TotalFightTime: totalFightTime
          }
        }];
        if (rewards.length) C.pushItems(s, out);
        return out;
      }
    },
    responseNames: {
      CSBattlePVPStartReq: "SCBattleStartResp"
    }
  };
};
