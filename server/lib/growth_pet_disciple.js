"use strict";
/* 宠物扩展 + 弟子社交 / 信件 */

module.exports = function createPetDiscipleHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  // ---------------- Pet helpers ----------------
  function petInfoObj(p) {
    return {
      PetId: num(p.petId),
      CapturedAt: num(p.capturedAt),
      Contracted: !!p.contracted,
      Favorability: num(p.favorability),
      ContractCount: num(p.contractCount),
      Level: num(p.level, 1),
      Realm: num(p.realm, 1),
      RefineAttrs: p.refine || {},
      PendingRefineAttrs: p.pendingRefine || {},
      SkillCooldownEndAt: num(p.skillCooldownEndAt),
      SkillBuffEndAt: num(p.skillBuffEndAt),
      Power: num(p.power)
    };
  }
  function petsObj(s) { return (s.pets || []).map(petInfoObj); }
  function patrolRespObj(s) {
    const pe = C.petExtra(s);
    return {
      Tasks: pe.patrolTasks.map(function (t) {
        return {
          TaskId: num(t.taskId),
          PetId: num(t.petId),
          StartAt: num(t.startAt),
          EndAt: num(t.endAt),
          TreasureId: num(t.treasureId)
        };
      }),
      DispatchCount: num(pe.dispatched),
      RemovedTaskIds: []
    };
  }
  function findPet(s, petId) {
    return (s.pets || []).find(function (p) { return num(p.petId) === num(petId); }) || null;
  }
  function treasureRows() { return C.table("pet_tbpettreasure"); }
  function treasureRow(id) {
    return treasureRows().find(function (r) { return num(r.id) === num(id); }) || null;
  }
  function pickTreasureRow() {
    const rows = treasureRows();
    if (!rows.length) return null;
    const total = rows.reduce(function (a, r) { return a + Math.max(1, num(r.weight, 1)); }, 0);
    let roll = Math.random() * total;
    for (let i = 0; i < rows.length; i++) {
      roll -= Math.max(1, num(rows[i].weight, 1));
      if (roll <= 0) return rows[i];
    }
    return rows[rows.length - 1];
  }
  function treasureObj(s, t) {
    return {
      TreasureId: num(t.treasureId),
      ConfigId: num(t.configId),
      OwnerRoleId: num(t.ownerRoleId || s.player.roleId),
      PetId: num(t.petId),
      ExpireAt: num(t.expireAt),
      ClaimCount: num(t.claimCount),
      Claimed: !!t.claimed,
      Shared: !!t.shared
    };
  }
  function ensureTreasure(s, treasureId, create) {
    const pe = C.petExtra(s);
    let t = pe.guildTreasures.find(function (x) { return num(x.treasureId) === num(treasureId); });
    if (!t && create) {
      const row = pickTreasureRow();
      const pet = (s.pets || [])[0];
      t = {
        treasureId: num(treasureId) || 5000 + C.nextSeq(s, "petTreasure"),
        configId: row ? num(row.id) : 1,
        ownerRoleId: num(s.player.roleId),
        petId: pet ? num(pet.petId) : 0,
        expireAt: Date.now() + (row ? num(row.alliance_chest_time, 86400) : 86400) * 1000,
        claimCount: 0,
        claimed: false,
        shared: true,
        claims: []
      };
      pe.guildTreasures.push(t);
    }
    return t || null;
  }

  // ---------------- Disciple social helpers ----------------
  function ensureLetters(s) {
    const ds = C.discipleSocialState(s);
    if (!ds.letters.length) {
      const apprentices = s.apprentices || [];
      const source = apprentices.length ? apprentices : [{ id: 0, configId: 1, buildingId: 0 }];
      source.slice(0, 5).forEach(function (a) {
        const id = num(ds.nextLetterId) || 1;
        ds.nextLetterId = id + 1;
        ds.letters.push({
          id: id,
          configId: num(a.configId) || 1,
          apprenticeId: num(a.id),
          buildingId: num(a.buildingId),
          triggerTime: Date.now(),
          isRead: false,
          isResolved: false
        });
      });
    }
    return ds;
  }
  function letterObj(l) {
    return {
      Id: num(l.id),
      ConfigId: num(l.configId),
      ApprenticeId: num(l.apprenticeId),
      BuildingId: num(l.buildingId),
      TriggerTime: num(l.triggerTime),
      IsRead: !!l.isRead,
      IsResolved: !!l.isResolved
    };
  }
  function letterListObj(s) {
    const ds = ensureLetters(s);
    return { Letters: ds.letters.map(letterObj), Removed: [], IsFull: ds.letters.length >= 100 };
  }
  function ensureHelps(s) {
    const ds = C.discipleSocialState(s);
    if (!ds.helps.length) {
      const apprentices = s.apprentices || [];
      const source = apprentices.length ? apprentices : [{ id: 0, configId: 1 }];
      source.slice(0, 3).forEach(function (a) {
        const id = num(ds.nextHelpId) || 1;
        ds.nextHelpId = id + 1;
        ds.helps.push({
          id: id,
          configId: num(a.configId) || 1,
          apprenticeId: num(a.id),
          triggerTime: Date.now(),
          choice: 0,
          answerTime: 0,
          isFollowupRead: false
        });
      });
    }
    return ds;
  }
  function helpObj(h) {
    return {
      Id: num(h.id),
      ConfigId: num(h.configId),
      ApprenticeId: num(h.apprenticeId),
      TriggerTime: num(h.triggerTime),
      Choice: num(h.choice),
      AnswerTime: num(h.answerTime),
      IsFollowupRead: !!h.isFollowupRead
    };
  }
  function friendObj(f) {
    return {
      FriendUserId: num(f.friendUserId),
      FriendRoleId: num(f.friendRoleId),
      ApprenticeId: num(f.apprenticeId),
      Affinity: num(f.affinity),
      UsedCount: f.usedCount || {},
      CdEndTime: f.cdEndTime || {},
      AttrId: num(f.attrId),
      RoleSimple: f.roleSimple || {}
    };
  }
  function ensureFriend(s, friendUserId, apprenticeId) {
    const ds = C.discipleSocialState(s);
    let f = ds.friends.find(function (x) {
      return (num(friendUserId) > 0 && num(x.friendUserId) === num(friendUserId)) ||
        (num(apprenticeId) > 0 && num(x.apprenticeId) === num(apprenticeId));
    });
    if (!f) {
      f = {
        friendUserId: num(friendUserId),
        friendRoleId: num(friendUserId),
        apprenticeId: num(apprenticeId),
        affinity: 0,
        usedCount: {},
        cdEndTime: {},
        attrId: 0,
        roleSimple: C.roleSimple(s, num(friendUserId) || num(s.player.roleId), { Name: num(friendUserId) > 0 ? ("道友" + num(friendUserId)) : "仙门同道" })
      };
      ds.friends.push(f);
    }
    return f;
  }
  function loyaltyObj(s) {
    const ds = C.discipleSocialState(s);
    const l = ds.loyalty;
    const prestige = num(s.prestige && s.prestige.value);
    const mainLv = api.buildingLevel ? api.buildingLevel(s, 1001) : 1;
    const dims = [
      { Dimension: 1, Score: Math.max(0, Math.min(100, Math.floor(prestige / 10))) },
      { Dimension: 2, Score: Math.max(0, Math.min(100, mainLv * 10)) },
      { Dimension: 3, Score: 60 }
    ];
    return {
      LoyaltyMilli: num(l.loyaltyMilli, 80000),
      SettleTime: num(l.settleTime, Date.now()),
      ChangePerMinuteMilli: 0,
      RangeMinMilli: 0,
      RangeMaxMilli: 100000,
      TargetScore: 80,
      Dimensions: dims,
      StrikeEndTime: num(l.strikeEndTime),
      DailyMaxLoyaltyMilli: {}
    };
  }

  return {
    petsObj: petsObj,
    patrolRespObj: patrolRespObj,
    handlers: {
      // ================= 宠物扩展 =================
      CSPetSkillUseReq: function (ctx, body) {
        const s = store.get();
        const ids = Array.isArray(body && body.PetIds) ? body.PetIds.map(num) : [];
        const nowMs = Date.now();
        ids.forEach(function (pid) {
          const p = findPet(s, pid);
          if (!p) return;
          const cfg = C.api.petRow ? C.api.petRow(pid) : null;
          const rowCfg = cfg || (api.config && api.config.petRow ? api.config.petRow(pid) : null);
          const skillGroup = rowCfg ? num(rowCfg.skill_id) : 0;
          const rows = C.table("pet_tbpetskill").filter(function (r) { return num(r.skill_id) === skillGroup; });
          const lv = num(p.level, 1);
          const skillRow = rows.find(function (r) { return num(r.skill_level) === lv; }) || rows[0] || null;
          const cd = skillRow ? Math.max(1, num(skillRow.cd, 60)) : 60;
          p.skillCooldownEndAt = nowMs + cd * 1000;
          p.skillBuffEndAt = nowMs + Math.max(60, cd) * 1000;
        });
        api.evaluateTasks(s);
        store.save();
        return [{ name: "SCPetSkillUseResp", obj: { Pets: petsObj(s) } }, { name: "SCPetResp", obj: { Pets: petsObj(s) } }];
      },

      CSGetPetPatrolInfoReq: function (ctx, body) {
        const s = store.get();
        const pe = C.petExtra(s);
        return [{
          name: "SCPetPatrolResp",
          obj: {
            Tasks: pe.patrolTasks.map(function (t) {
              return { TaskId: num(t.taskId), PetId: num(t.petId), StartAt: num(t.startAt), EndAt: num(t.endAt), TreasureId: num(t.treasureId) };
            }),
            DispatchCount: num(pe.dispatched),
            RemovedTaskIds: []
          }
        }];
      },

      CSPetPatrolDispatchReq: function (ctx, body) {
        const s = store.get();
        const pe = C.petExtra(s);
        const petId = num(body && body.PetId);
        const pet = findPet(s, petId);
        if (pet) {
          let taskId = num(body && body.TaskId);
          let task = pe.patrolTasks.find(function (t) { return num(t.taskId) === taskId; });
          const row = pickTreasureRow();
          if (!task) {
            if (!(taskId > 0)) taskId = 1000 + C.nextSeq(s, "petPatrol");
            task = { taskId: taskId, petId: petId, startAt: Date.now(), endAt: 0, treasureId: row ? num(row.id) : 1 };
            pe.patrolTasks.push(task);
          } else {
            task.petId = petId;
            task.startAt = Date.now();
            task.treasureId = row ? num(row.id) : num(task.treasureId, 1);
          }
          task.endAt = task.startAt + (row ? num(row.time, 3600) : 3600) * 1000;
          pe.dispatched = pe.patrolTasks.length;
          pe.patrolDay = C.dayKey();
          api.evaluateTasks(s);
          store.save();
        }
        const out = [
          { name: "SCPetPatrolDispatchResp", obj: {} },
          {
            name: "SCPetPatrolResp",
            obj: {
              Tasks: pe.patrolTasks.map(function (t) {
                return { TaskId: num(t.taskId), PetId: num(t.petId), StartAt: num(t.startAt), EndAt: num(t.endAt), TreasureId: num(t.treasureId) };
              }),
              DispatchCount: num(pe.dispatched),
              RemovedTaskIds: []
            }
          }
        ];
        return out;
      },

      CSPetPatrolClaimReq: function (ctx, body) {
        const s = store.get();
        const pe = C.petExtra(s);
        const taskId = num(body && body.TaskId);
        const idx = pe.patrolTasks.findIndex(function (t) { return num(t.taskId) === taskId; });
        const rewards = [];
        if (idx >= 0) {
          const task = pe.patrolTasks[idx];
          if (num(task.endAt) > Date.now()) {
            return [
              {
                name: "SCPetPatrolClaimResp",
                obj: { Rewards: [], GuildTreasure: {} }
              },
              api.itemListPush(s)
            ];
          }
          pe.patrolTasks.splice(idx, 1);
          const row = treasureRow(task.treasureId);
          if (row && num(row.reward) > 0) {
            C.grantItems(s, C.rewardItems(num(row.reward)), rewards);
          }
          if (!rewards.length) {
            C.grantItems(s, [{ ItemId: 1901, ItemNum: 100 }, { ItemId: 3, ItemNum: 500 }], rewards);
          }
          pe.dispatched = pe.patrolTasks.length;
          // 巡逻归来生成一个可分享的仙盟宝藏。
          const treasure = ensureTreasure(s, 0, true);
          treasure.petId = num(task.petId);
          treasure.expireAt = Date.now() + 24 * 3600 * 1000;
          api.evaluateTasks(s);
          store.save();
        }
        const out = [
          {
            name: "SCPetPatrolClaimResp",
            obj: { Rewards: rewards, GuildTreasure: pe.guildTreasures.length ? treasureObj(s, pe.guildTreasures[pe.guildTreasures.length - 1]) : {} }
          },
          api.itemListPush(s)
        ];
        return out;
      },

      CSGetPetGuildTreasureInfoReq: function (ctx, body) {
        const s = store.get();
        const pe = C.petExtra(s);
        const shared = pe.guildTreasures.filter(function (t) { return t.shared; }).map(function (t) { return treasureObj(s, t); });
        const mine = pe.guildTreasures.filter(function (t) { return num(t.ownerRoleId || s.player.roleId) === num(s.player.roleId); }).map(function (t) { return treasureObj(s, t); });
        return [{
          name: "SCGetPetGuildTreasureInfoResp",
          obj: { Shared: shared, Mine: mine, DailyClaimCount: num(pe.dailyClaimCount) }
        }];
      },

      CSPetGuildTreasureDetailReq: function (ctx, body) {
        const s = store.get();
        const t = ensureTreasure(s, body && body.TreasureId, false);
        if (!t) {
          return [{ name: "SCPetGuildTreasureDetailResp", obj: { Treasure: {}, Claims: [] } }];
        }
        return [{
          name: "SCPetGuildTreasureDetailResp",
          obj: {
            Treasure: treasureObj(s, t),
            Claims: (t.claims || []).map(function (c) {
              return { RoleId: num(c.roleId), ClaimedAt: num(c.claimedAt), Rewards: c.rewards || [], Lucky: !!c.lucky };
            })
          }
        }];
      },

      CSSharePetGuildTreasureReq: function (ctx, body) {
        const s = store.get();
        const pe = C.petExtra(s);
        const t = ensureTreasure(s, body && body.TreasureId, true);
        t.shared = true;
        t.expireAt = Math.max(num(t.expireAt), Date.now() + 24 * 3600 * 1000);
        store.save();
        return [{
          name: "SCSharePetGuildTreasureResp",
          obj: { Treasure: treasureObj(s, t) }
        }, {
          name: "SCGetPetGuildTreasureInfoResp",
          obj: {
            Shared: pe.guildTreasures.filter(function (x) { return x.shared; }).map(function (x) { return treasureObj(s, x); }),
            Mine: pe.guildTreasures.map(function (x) { return treasureObj(s, x); }),
            DailyClaimCount: num(pe.dailyClaimCount)
          }
        }];
      },

      CSClaimPetGuildTreasureReq: function (ctx, body) {
        const s = store.get();
        const t = ensureTreasure(s, body && body.TreasureId, true);
        const rewards = [];
        let lucky = false;
        if (t) {
          const row = treasureRow(t.configId);
          const already = (t.claims || []).some(function (c) { return num(c.roleId) === num(s.player.roleId); });
          if (!already) {
            const big = row && Array.isArray(row.alliance_chest_reward_big) ? row.alliance_chest_reward_big : [];
            const small = row && Array.isArray(row.alliance_chest_reward_small) ? row.alliance_chest_reward_small : [];
            lucky = Math.random() * 10000 < (row ? num(row.alliance_chest_pro, 1000) : 1000) / 10;
            const source = lucky ? big : small;
            if (source.length) C.grantItems(s, C.pairListToItems(source), rewards);
            if (!rewards.length) C.grantItems(s, [{ ItemId: 1901, ItemNum: 100 }], rewards);
            t.claims = t.claims || [];
            t.claims.push({ roleId: num(s.player.roleId), claimedAt: Date.now(), rewards: rewards, lucky: lucky });
            t.claimCount = num(t.claimCount) + 1;
            t.claimed = true;
            const pe = C.petExtra(s);
            pe.dailyClaimCount = num(pe.dailyClaimCount) + 1;
            pe.treasureClaims[String(num(t.treasureId))] = true;
            api.evaluateTasks(s);
            store.save();
          }
        }
        const out = [
          { name: "SCClaimPetGuildTreasureResp", obj: { Treasure: t ? treasureObj(s, t) : {}, Rewards: rewards, Lucky: lucky } },
          api.itemListPush(s)
        ];
        return out;
      },

      CSPetReplaceRefineReq: function (ctx, body) {
        const s = store.get();
        const p = findPet(s, body && body.PetId);
        if (p) {
          if (p.pendingRefine && typeof p.pendingRefine === "object" && Object.keys(p.pendingRefine).length) {
            p.refine = Object.assign({}, p.refine || {}, p.pendingRefine);
            p.pendingRefine = {};
          } else if (!p.refine || typeof p.refine !== "object") {
            p.refine = {};
          }
          store.save();
        }
        return [
          { name: "SCPetReplaceRefineResp", obj: {} },
          { name: "SCPetResp", obj: { Pets: petsObj(s) } }
        ];
      },

      // ================= 弟子社交 / 信件 =================
      CSDiscipleLettersReq: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCDiscipleLetters", obj: letterListObj(s) }];
      },

      CSDiscipleReadLetterReq: function (ctx, body) {
        const s = store.get();
        const ds = ensureLetters(s);
        const id = num(body && body.LetterId);
        const l = ds.letters.find(function (x) { return num(x.id) === id; });
        if (l) {
          l.isRead = true;
          store.save();
        }
        return [
          { name: "SCDiscipleReadLetterResp", obj: {} },
          { name: "SCDiscipleLetters", obj: letterListObj(s) }
        ];
      },

      CSDiscipleComplaintLetterReq: function (ctx, body) {
        const s = store.get();
        const ds = ensureLetters(s);
        const apprenticeId = num(body && body.ApprenticeId);
        const a = (s.apprentices || []).find(function (x) { return num(x.id) === apprenticeId; });
        const id = num(ds.nextLetterId) || 1;
        ds.nextLetterId = id + 1;
        ds.letters.push({
          id: id,
          configId: num(body && body.Trigger) || (a ? num(a.configId) : 1),
          apprenticeId: apprenticeId,
          buildingId: a ? num(a.buildingId) : 0,
          triggerTime: Date.now(),
          isRead: false,
          isResolved: false
        });
        store.save();
        return [
          { name: "SCDiscipleComplaintLetterResp", obj: { Generated: true } },
          { name: "SCDiscipleLetters", obj: letterListObj(s) }
        ];
      },

      CSDiscipleHelpsReq: function (ctx, body) {
        const s = store.get();
        const ds = ensureHelps(s);
        return [{
          name: "SCDiscipleHelps",
          obj: { Helps: ds.helps.map(helpObj), Removed: [], IsFull: ds.helps.length >= 50 }
        }];
      },

      CSDiscipleAnswerHelpReq: function (ctx, body) {
        const s = store.get();
        const ds = ensureHelps(s);
        const help = ds.helps.find(function (h) { return num(h.id) === num(body && body.HelpId); });
        if (help) {
          help.choice = num(body && body.Choice);
          help.answerTime = Date.now();
          help.isFollowupRead = false;
          store.save();
        }
        return [{ name: "SCDiscipleAnswerHelpResp", obj: {} }];
      },

      CSDiscipleReadHelpFollowupReq: function (ctx, body) {
        const s = store.get();
        const ds = ensureHelps(s);
        const help = ds.helps.find(function (h) { return num(h.id) === num(body && body.HelpId); });
        if (help) {
          help.isFollowupRead = true;
          store.save();
        }
        return [{ name: "SCDiscipleReadHelpFollowupResp", obj: {} }];
      },

      CSDiscipleFriendPossessReq: function (ctx, body) {
        const s = store.get();
        const f = ensureFriend(s, num(body && body.FriendUserId), num(body && body.ApprenticeId));
        store.save();
        const ds = C.discipleSocialState(s);
        return [
          { name: "SCDiscipleFriendPossessResp", obj: { Friend: friendObj(f) } },
          { name: "SCDiscipleFriendNotify", obj: { Friends: ds.friends.map(friendObj) } }
        ];
      },

      CSDiscipleFriendInteractReq: function (ctx, body) {
        const s = store.get();
        const f = ensureFriend(s, 0, num(body && body.ApprenticeId));
        const type = num(body && body.InteractType) || 1;
        const delta = type >= 3 ? 20 : 10;
        f.affinity = num(f.affinity) + delta;
        if (!f.usedCount || typeof f.usedCount !== "object") f.usedCount = {};
        f.usedCount[String(type)] = num(f.usedCount[String(type)]) + 1;
        if (!f.cdEndTime || typeof f.cdEndTime !== "object") f.cdEndTime = {};
        f.cdEndTime[String(type)] = Date.now() + 60 * 1000;
        if (!f.attrId) {
          const attrs = (s.apprentices || []).find(function (a) { return num(a.id) === num(body && body.ApprenticeId); });
          if (attrs && Array.isArray(attrs.attrs) && attrs.attrs.length) f.attrId = num(attrs.attrs[0]);
        }
        api.evaluateTasks(s);
        store.save();
        const ds = C.discipleSocialState(s);
        return [
          {
            name: "SCDiscipleFriendInteractResp",
            obj: { Friend: friendObj(f), InteractType: type, AffinityDelta: delta }
          },
          { name: "SCDiscipleFriendNotify", obj: { Friends: ds.friends.map(friendObj) } }
        ];
      },

      CSDiscipleCollectionInfoReq: function (ctx, body) {
        const s = store.get();
        const ds = C.discipleSocialState(s);
        // 同步已拥有弟子的真实属性到图鉴已解锁列表，不伪造未拥有属性。
        const owned = [];
        (s.apprentices || []).forEach(function (a) {
          (Array.isArray(a.attrs) ? a.attrs : []).forEach(function (id) {
            const aid = num(id);
            if (aid > 0 && owned.indexOf(aid) < 0) owned.push(aid);
          });
        });
        let changed = false;
        owned.forEach(function (aid) {
          if (ds.collectionAttrs.indexOf(aid) < 0) {
            ds.collectionAttrs.push(aid);
            changed = true;
          }
        });
        if (changed) store.save();
        return [{
          name: "SCDiscipleCollectionNotify",
          obj: { AttrIds: ds.collectionAttrs.map(num), ClaimedIds: ds.collectionClaimed.map(num) }
        }];
      },

      CSDiscipleCollectionRewardReq: function (ctx, body) {
        const s = store.get();
        const ds = C.discipleSocialState(s);
        const id = num(body && body.Id);
        const items = [];
        const attrRow = id > 0 ? C.table("disciple_tbdiscipleattr").find(function (r) { return num(r.id) === id; }) : null;
        const unlocked = id > 0 && (
          ds.collectionAttrs.indexOf(id) >= 0 ||
          (s.apprentices || []).some(function (a) {
            return Array.isArray(a.attrs) && a.attrs.map(num).indexOf(id) >= 0;
          })
        );
        if (id > 0 && attrRow && unlocked && ds.collectionClaimed.indexOf(id) < 0) {
          if (ds.collectionAttrs.indexOf(id) < 0) ds.collectionAttrs.push(id);
          ds.collectionClaimed.push(id);
          const amount = Math.max(100, num(attrRow.power, 1000));
          C.grantItems(s, [{ ItemId: 3, ItemNum: amount }, { ItemId: 80001, ItemNum: Math.max(50, Math.floor(amount / 10)) }], items);
          api.evaluateTasks(s);
          store.save();
        }
        const out = [
          { name: "SCDiscipleCollectionRewardResp", obj: { Id: id, Items: items } },
          {
            name: "SCDiscipleCollectionNotify",
            obj: { AttrIds: ds.collectionAttrs.map(num), ClaimedIds: ds.collectionClaimed.map(num) }
          }
        ];
        if (items.length) C.pushItems(s, out);
        return out;
      },

      CSDiscipleLoyaltyInfoReq: function (ctx, body) {
        const s = store.get();
        const ds = C.discipleSocialState(s);
        ds.loyalty.settleTime = Date.now();
        store.save();
        return [{
          name: "SCDiscipleLoyaltyInfoResp",
          obj: { Loyalty: loyaltyObj(s) }
        }];
      }
    },
    responseNames: {
      CSDiscipleCollectionInfoReq: "SCDiscipleCollectionNotify"
    }
  };
};
