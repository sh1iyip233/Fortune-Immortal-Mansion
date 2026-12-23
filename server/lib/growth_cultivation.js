"use strict";
/* 仙途天赋 / 神通 / 天书（法器） / 羁绊（Vinculo） */

module.exports = function createCultivationHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function pathInfoObj(s) {
    const pp = C.playerPath(s);
    return {
      CurPathId: num(pp.curPathId, 1),
      Level: num(pp.level, 1),
      Exp: num(pp.exp),
      FirstRechooseExpireTimeSec: num(pp.firstRechooseExpireTimeSec),
      IsFirstRechooseUsed: !!pp.isFirstRechooseUsed,
      TotalRechooseCount: num(pp.totalRechooseCount),
      SendPillCount: num(pp.sendPillCount),
      ChangePathCdEndTimeSec: num(pp.changePathCdEndTimeSec),
      SkillCdMap: pp.skillCdMap || {},
      CurTalentPoint: num(pp.curTalentPoint),
      MaxTalentPoint: num(pp.maxTalentPoint),
      FormulationUsedTimes: pp.formulationUsedTimes || {},
      ReceivePillCount: num(pp.receivePillCount),
      MaxLevel: num(pp.maxLevel, 30)
    };
  }

  function talentTreeObj(s, targetPathId) {
    const pp = C.playerPath(s);
    const pid = num(targetPathId) || num(pp.curPathId, 1);
    const tree = C.pathTree(s, pid);
    const nodes = Object.keys(tree.nodes || {}).map(function (k) {
      return { NodeId: num(k), NodeLevel: num(tree.nodes[k]) };
    }).filter(function (n) { return n.NodeId > 0 && n.NodeLevel > 0; });
    return {
      Nodes: nodes,
      CurTalentPoint: num(tree.points !== undefined ? tree.points : pp.curTalentPoint),
      MaxTalentPoint: num(pp.maxTalentPoint),
      TalentResetCdEndTimeSec: num(pp.talentResetCdEndTimeSec),
      TargetPathId: pid
    };
  }

  function refreshTalentPoints(s, tree) {
    const pp = C.playerPath(s);
    if (tree.points === undefined) tree.points = 0;
    return tree;
  }

  // ---- 神通 ----
  function shenTongRows() { return C.table("newrolev2_tbroleshentong"); }
  function shenTongValid(id) {
    return shenTongRows().some(function (r) { return num(r.id) === num(id); });
  }
  function shenTongLvlRows(id) {
    return C.table("newrolev2_tbshentonglvl").filter(function (r) { return num(r.group_id) === num(id); })
      .sort(function (a, b) { return num(a.level) - num(b.level); });
  }

  // ---- 天书 / 法器 ----
  function sutraRow(id) {
    return C.table("treasure_tbtreasure").find(function (r) { return num(r.id) === num(id); }) || null;
  }
  function sutraListObj(s) {
    const st = C.sutraState(s);
    return {
      RoleId: s.player.roleId,
      Sutras: st.list.map(function (x) { return { Id: num(x.id), StarLvl: num(x.starLvl, 1) }; }),
      Books: st.books.map(function (b) { return { BookId: num(b.bookId), Lvl: num(b.lvl, 1) }; }),
      Wears: st.wears.map(function (w) { return { Pos: num(w.pos), SutraId: num(w.sutraId) }; }),
      Lotterys: st.lotterys.map(function (l) { return { LotteryId: num(l.lotteryId), SumCnt: num(l.sumCnt) }; }),
      LotteryInfo: {
        Level: num(st.lotteryInfo.level, 1),
        LevelCount: num(st.lotteryInfo.levelCount),
        TotalCount: num(st.lotteryInfo.totalCount)
      }
    };
  }
  function sutraUpdateObj(s) {
    const st = C.sutraState(s);
    return {
      RoleId: s.player.roleId,
      Sutras: st.list.map(function (x) { return { Id: num(x.id), StarLvl: num(x.starLvl, 1) }; }),
      Wears: st.wears.map(function (w) { return { Pos: num(w.pos), SutraId: num(w.sutraId) }; }),
      Lotterys: st.lotterys.map(function (l) { return { LotteryId: num(l.lotteryId), SumCnt: num(l.sumCnt) }; }),
      LotteryInfo: {
        Level: num(st.lotteryInfo.level, 1),
        LevelCount: num(st.lotteryInfo.levelCount),
        TotalCount: num(st.lotteryInfo.totalCount)
      }
    };
  }
  function nextSutraStarCost(row, starLvl) {
    if (!row) return 1;
    const rows = C.table("treasure_tbtreasurestar").filter(function (r) { return num(r.group_id) === num(row.star_group); });
    const cur = rows.find(function (r) { return num(r.lvl) === num(starLvl); });
    return cur ? Math.max(1, num(cur.cost, 1)) : Math.max(1, starLvl * 10);
  }
  function tryUpgradeSutra(s, sutraId) {
    const st = C.sutraState(s);
    const item = st.list.find(function (x) { return num(x.id) === num(sutraId); });
    if (!item) return null;
    const row = sutraRow(sutraId);
    const debris = row ? num(row.debris) : 0;
    const cost = nextSutraStarCost(row, item.starLvl);
    if (debris > 0) {
      // 碎片不足时也允许升级一次（本地体验优先）；有碎片则真实扣除。
      if (C.hasItem(s, debris, cost)) C.consumeItem(s, debris, cost);
      else C.consumeItem(s, debris, Math.min(num(s.items && s.items[String(debris)]), cost));
    }
    const old = num(item.starLvl, 1);
    item.starLvl = old + 1;
    return { SutraId: num(sutraId), OldLevel: old, NewLevel: old + 1 };
  }

  // ---- 羁绊 ----
  function vinculoObj(v) {
    return {
      Id: num(v.id),
      Lv: num(v.lv, 1),
      Exp: num(v.exp),
      Active: !!v.active,
      FragNum: num(v.fragNum),
      Cp: num(v.cp),
      CurPassedBattleId: num(v.curPassedBattleId)
    };
  }
  function vinculoMapObj(s) {
    const vs = C.vinculoState(s).map;
    const out = {};
    Object.keys(vs).forEach(function (k) {
      const v = vs[k];
      out[num(v.id)] = vinculoObj(v);
    });
    return out;
  }
  function ensureVinculo(s, id) {
    const vs = C.vinculoState(s).map;
    const key = String(num(id));
    if (!vs[key]) {
      vs[key] = { id: num(id), lv: 1, exp: 0, active: false, fragNum: 0, cp: 0, curPassedBattleId: 0 };
    }
    return vs[key];
  }

  function elixirFairs(s) {
    if (!s.extras || typeof s.extras !== "object") s.extras = {};
    if (!s.extras.elixirFairs || typeof s.extras.elixirFairs !== "object") s.extras.elixirFairs = {};
    return s.extras.elixirFairs;
  }
  function elixirFairObj(f) {
    if (!f) return {};
    return {
      ThemeId: num(f.themeId),
      PillItemId: num(f.pillItemId),
      OwnerRoleId: num(f.ownerRoleId),
      OwnerName: f.ownerName || "",
      GuildId: num(f.guildId),
      GuildSimpleName: f.guildSimpleName || "",
      CreateTimeMs: num(f.createTimeMs),
      ExpireTimeMs: num(f.expireTimeMs),
      ClaimLimit: num(f.claimLimit, 10),
      ClaimedRoleIds: Array.isArray(f.claimedRoleIds) ? f.claimedRoleIds.map(num) : [],
      RecipeId: num(f.recipeId),
      PillLevel: num(f.pillLevel, 1)
    };
  }

  return {
    pathInfoObj: pathInfoObj,
    talentTreeObj: talentTreeObj,
    sutraListObj: sutraListObj,
    vinculoMapObj: vinculoMapObj,
    handlers: {
      // ================= 仙途天赋树 =================
      CSPlayerPathInfoReq: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCPlayerPathInfoResp", obj: { PathInfo: pathInfoObj(s) } }];
      },

      CSPlayerPathTalentTreeReq: function (ctx, body) {
        const s = store.get();
        return [{
          name: "SCPlayerPathTalentTreeResp",
          obj: talentTreeObj(s, body && body.TargetPathId)
        }];
      },

      CSPlayerPathTalentAddPointReq: function (ctx, body) {
        const s = store.get();
        const pp = C.playerPath(s);
        const nodeId = num(body && body.NodeId);
        const tree = C.pathTree(s, pp.curPathId);
        refreshTalentPoints(s, tree);
        let points = tree.points !== undefined ? num(tree.points) : num(pp.curTalentPoint);
        // 新手/测试账号没有天赋点时自动补一点，保证加点功能可用。
        if (points <= 0 && !Object.keys(tree.nodes).length) {
          points = 1;
          pp.maxTalentPoint = Math.max(num(pp.maxTalentPoint), 1);
        }
        if (nodeId > 0 && points > 0) {
          const maxLv = 10;
          const cur = num(tree.nodes[String(nodeId)]);
          if (cur < maxLv) {
            tree.nodes[String(nodeId)] = cur + 1;
            points -= 1;
          }
        }
        tree.points = points;
        pp.curTalentPoint = points;
        pp.maxTalentPoint = Math.max(num(pp.maxTalentPoint), num(pp.curTalentPoint));
        store.save();
        return [
          { name: "SCPlayerPathTalentTreeResp", obj: talentTreeObj(s, pp.curPathId) },
          { name: "SCPlayerPathInfoResp", obj: { PathInfo: pathInfoObj(s) } }
        ];
      },

      CSPlayerPathTalentResetReq: function (ctx, body) {
        const s = store.get();
        const pp = C.playerPath(s);
        const tree = C.pathTree(s, pp.curPathId);
        refreshTalentPoints(s, tree);
        let used = 0;
        Object.keys(tree.nodes).forEach(function (k) { used += num(tree.nodes[k]); });
        tree.nodes = {};
        tree.points = num(tree.points) + used;
        pp.curTalentPoint = num(pp.curTalentPoint) + used;
        pp.talentResetCdEndTimeSec = 0;
        store.save();
        return [
          { name: "SCPlayerPathTalentTreeResp", obj: talentTreeObj(s, pp.curPathId) },
          { name: "SCPlayerPathInfoResp", obj: { PathInfo: pathInfoObj(s) } }
        ];
      },

      CSPlayerPathRechooseReq: function (ctx, body) {
        const s = store.get();
        const pp = C.playerPath(s);
        const newPath = num(body && body.NewPathId) || 1;
        if (newPath !== num(pp.curPathId)) {
          if (!pp.isFirstRechooseUsed) pp.isFirstRechooseUsed = true;
          pp.totalRechooseCount = num(pp.totalRechooseCount) + 1;
          pp.curPathId = newPath;
          pp.talentResetCdEndTimeSec = 0;
          store.save();
        }
        return [
          { name: "SCPlayerPathRechooseResp", obj: { RecentReward: [] } },
          { name: "SCPlayerPathInfoResp", obj: { PathInfo: pathInfoObj(s) } }
        ];
      },

      CSPlayerPathStartElixirFairReq: function (ctx, body) {
        const s = store.get();
        const themeId = num(body && body.ThemeId) || 1;
        const recipe = C.table("liandan_tbliandanrecipe").find(function (r) { return num(r.id) === 101; })
          || C.table("liandan_tbliandanrecipe")[0] || {};
        const recipeId = num(recipe.id, 101);
        const products = C.table("liandan_tbliandanproduct").filter(function (r) { return num(r.recipe) === recipeId; });
        const firstProd = products.find(function (r) { return Array.isArray(r.product) && num(r.product[0]) > 0; });
        const pillItemId = firstProd ? num(firstProd.product[0]) : 1201;
        const nodeId = 1000 + C.nextSeq(s, "elixirFair");
        const nowMs = Date.now();
        const fair = {
          nodeId: nodeId,
          themeId: themeId,
          pillItemId: pillItemId,
          ownerRoleId: num(s.player.roleId),
          ownerName: s.player.name || "",
          guildId: s.guild ? num(s.guild.id) : 0,
          guildSimpleName: s.guild ? (s.guild.simpleName || s.guild.name || "") : "",
          createTimeMs: nowMs,
          expireTimeMs: nowMs + 24 * 3600 * 1000,
          claimLimit: 10,
          claimedRoleIds: [],
          recipeId: recipeId,
          pillLevel: 1
        };
        elixirFairs(s)[String(nodeId)] = fair;
        store.save();
        return [{
          name: "SCPlayerPathStartElixirFairResp",
          obj: {
            NodeId: nodeId,
            Pos: { X: 15, Y: 15, Vwid: num(s.slg && s.slg.worldId, 1) },
            Info: elixirFairObj(fair)
          }
        }];
      },

      CSPlayerPathClaimElixirFairReq: function (ctx, body) {
        const s = store.get();
        const nodeId = num(body && body.NodeId);
        const fair = elixirFairs(s)[String(nodeId)];
        const rewards = [];
        let remaining = 0;
        let rate = 100;
        if (fair) {
          const roleId = num(s.player.roleId);
          if (!Array.isArray(fair.claimedRoleIds)) fair.claimedRoleIds = [];
          if (fair.claimedRoleIds.indexOf(roleId) >= 0) {
            return [{
              name: "SCPlayerPathClaimElixirFairResp",
              obj: {
                NodeId: nodeId,
                Pos: { X: 15, Y: 15, Vwid: num(s.slg && s.slg.worldId, 1) },
                Rewards: [],
                RemainingClaims: Math.max(0, num(fair.claimLimit, 10) - fair.claimedRoleIds.length),
                RewardRate: 0,
                Info: elixirFairObj(fair)
              }
            }];
          }
          {
            const itemId = num(fair.pillItemId, 1201);
            const params = C.itemCfg(itemId);
            const productRows = C.table("liandan_tbliandanproduct").filter(function (r) { return num(r.recipe) === num(fair.recipeId, 101); });
            const prod = productRows.find(function (r) { return Array.isArray(r.product) && num(r.product[0]) > 0; });
            const rewardId = prod ? num(prod.product[0]) : itemId;
            const amount = prod && Array.isArray(prod.product) ? Math.max(1, num(prod.product[1], 1)) : 1;
            C.grantItems(s, [{ ItemId: rewardId, ItemNum: amount }], rewards);
            fair.claimedRoleIds.push(roleId);
            remaining = Math.max(0, num(fair.claimLimit, 10) - fair.claimedRoleIds.length);
            s.playerPath.receivePillCount = num(C.playerPath(s).receivePillCount) + 1;
            store.save();
          }
        }
        return [{
          name: "SCPlayerPathClaimElixirFairResp",
          obj: {
            NodeId: nodeId,
            Pos: { X: 15, Y: 15, Vwid: num(s.slg && s.slg.worldId, 1) },
            Rewards: rewards,
            RemainingClaims: remaining,
            RewardRate: rate,
            Info: elixirFairObj(fair)
          }
        }];
      },

      CSPlayerPathQueryElixirFairRewardInfoReq: function (ctx, body) {
        const s = store.get();
        const nodeId = num(body && body.NodeId);
        const fair = elixirFairs(s)[String(nodeId)];
        const records = [];
        if (fair && Array.isArray(fair.claimedRoleIds)) {
          fair.claimedRoleIds.forEach(function (rid) {
            records.push({
              PlayerInfo: C.roleSimple(s, rid),
              ClaimTimeMs: num(fair.createTimeMs),
              Reward: { ItemId: num(fair.pillItemId, 1201), ItemNum: 1 },
              RewardRate: 100
            });
          });
        }
        return [{
          name: "SCPlayerPathQueryElixirFairRewardInfoResp",
          obj: {
            NodeId: nodeId,
            Pos: fair ? { X: 15, Y: 15, Vwid: num(s.slg && s.slg.worldId, 1) } : { X: 0, Y: 0, Vwid: 0 },
            Info: elixirFairObj(fair),
            OwnerInfo: fair ? C.roleSimple(s, fair.ownerRoleId) : {},
            ClaimRecords: records,
            IsExist: !!fair
          }
        }];
      },

      CSPlayerPathSendPillReq: function (ctx, body) {
        const s = store.get();
        const target = num(body && body.TargetRoleId);
        const map = (body && body.PillId2Count) || {};
        const consumed = C.consumeItemMap(s, map);
        const sent = {};
        let total = 0;
        Object.keys(map).forEach(function (k) {
          const n = num(map[k]);
          if (n > 0) { sent[num(k)] = (sent[num(k)] || 0) + n; total += n; }
        });
        if (target > 0 && total > 0 && consumed.ok) {
          C.playerPath(s).sendPillCount = num(C.playerPath(s).sendPillCount) + total;
          store.save();
        } else if (total > 0 && !consumed.ok) {
          Object.keys(sent).forEach(function (k) { delete sent[k]; });
          total = 0;
        }
        return [{
          name: "SCPlayerPathSendPillResp",
          obj: { SendPillCount: total, PillId2Count: sent, TargetRoleId: target }
        }];
      },

      CSPlayerPathSendPillBySkillReq: function (ctx, body) {
        const s = store.get();
        const itemId = num(body && body.PillItemId);
        const targets = Array.isArray(body && body.TargetRoleId) ? body.TargetRoleId.map(num).filter(function (n) { return n > 0; }) : [];
        let count = 0;
        if (itemId > 0 && targets.length) {
          const have = num(s.items && s.items[String(itemId)]);
          count = Math.min(have, targets.length);
          if (count > 0) {
            C.consumeItem(s, itemId, count);
            C.playerPath(s).sendPillCount = num(C.playerPath(s).sendPillCount) + count;
            store.save();
          }
        }
        return [{
          name: "SCPlayerPathSendPillBySkillResp",
          obj: {
            SendPillCount: count,
            PillId2Count: count > 0 ? (function () { const o = {}; o[itemId] = count; return o; })() : {},
            TargetRoleId: targets.slice(0, count)
          }
        }];
      },

      // ================= 神通 =================
      CSRoleShenTongInit: function (ctx, body) {
        const s = store.get();
        const id = num(body && body.ShenTongId);
        if (id > 0 && shenTongValid(id)) {
          const st = api.ensureShentong(s);
          if (!st.list.some(function (x) { return num(x.shenTongId) === id; })) {
            const row = shenTongRows().find(function (r) { return num(r.id) === id; });
            const debris = row ? num(row.debris_id) : 0;
            const need = row ? num(row.debris_num, 10) : 0;
            if (debris > 0 && need > 0 && C.hasItem(s, debris, need)) C.consumeItem(s, debris, need);
            st.list.push({ shenTongId: id, level: 1 });
            store.save();
          }
        }
        const st = api.ensureShentong(s);
        return [
          { name: "SCRoleShenTongInit", obj: {} },
          { name: "SCRoleShenTongInfo", obj: api.shenTongInfoObj(s) },
          { name: "SCRoleShenTongUpdate", obj: { ShenTongs: st.list.map(function (x) { return { ShenTongId: num(x.shenTongId), Level: num(x.level, 1) }; }), EquippedShenTongs: st.equipped.map(num) } }
        ];
      },

      CSRoleShenTongLvUp: function (ctx, body) {
        const s = store.get();
        const id = num(body && body.ShenTongId);
        const st = api.ensureShentong(s);
        const item = st.list.find(function (x) { return num(x.shenTongId) === id; });
        if (item) {
          const rows = shenTongLvlRows(id);
          const cur = num(item.level, 1);
          const next = rows.find(function (r) { return num(r.level) === cur + 1; })
            || rows.find(function (r) { return num(r.level) > cur; });
          if (next) {
            const costs = C.pairListToItems(next.cost);
            costs.forEach(function (c) {
              if (C.hasItem(s, c.ItemId, c.ItemNum)) C.consumeItem(s, c.ItemId, c.ItemNum);
            });
            item.level = num(next.level, cur + 1);
            store.save();
          }
        }
        return [
          { name: "SCRoleShenTongLvUp", obj: {} },
          { name: "SCRoleShenTongInfo", obj: api.shenTongInfoObj(s) },
          { name: "SCRoleShenTongUpdate", obj: { ShenTongs: st.list.map(function (x) { return { ShenTongId: num(x.shenTongId), Level: num(x.level, 1) }; }), EquippedShenTongs: st.equipped.map(num) } }
        ];
      },

      CSRoleShenTongEquip: function (ctx, body) {
        const s = store.get();
        const st = api.ensureShentong(s);
        const rawSlot = num(body && body.SlotIndex);
        const slot = rawSlot >= 1 ? rawSlot - 1 : Math.max(0, rawSlot);
        const id = num(body && body.ShenTongId);
        if (slot >= 0 && slot < 4 && id > 0 && st.list.some(function (x) { return num(x.shenTongId) === id; })) {
          for (let i = 0; i < st.equipped.length; i++) {
            if (num(st.equipped[i]) === id) st.equipped[i] = 0;
          }
          st.equipped[slot] = id;
          store.save();
        }
        return [
          { name: "SCRoleShenTongEquip", obj: {} },
          { name: "SCRoleShenTongInfo", obj: api.shenTongInfoObj(s) },
          { name: "SCRoleShenTongUpdate", obj: { ShenTongs: st.list.map(function (x) { return { ShenTongId: num(x.shenTongId), Level: num(x.level, 1) }; }), EquippedShenTongs: st.equipped.map(num) } }
        ];
      },

      CSRoleShenTongUnequip: function (ctx, body) {
        const s = store.get();
        const st = api.ensureShentong(s);
        const rawSlot = num(body && body.SlotIndex);
        const slot = rawSlot >= 1 ? rawSlot - 1 : Math.max(0, rawSlot);
        if (slot >= 0 && slot < 4) {
          st.equipped[slot] = 0;
          store.save();
        }
        return [
          { name: "SCRoleShenTongUnequip", obj: {} },
          { name: "SCRoleShenTongInfo", obj: api.shenTongInfoObj(s) },
          { name: "SCRoleShenTongUpdate", obj: { ShenTongs: st.list.map(function (x) { return { ShenTongId: num(x.shenTongId), Level: num(x.level, 1) }; }), EquippedShenTongs: st.equipped.map(num) } }
        ];
      },

      // ================= 天书 / 法器 =================
      CSRoleSutraUnlockReq: function (ctx, body) {
        const s = store.get();
        const st = C.sutraState(s);
        const slotId = num(body && body.SlotId) || st.slots.length + 1;
        if (st.slots.indexOf(slotId) < 0) st.slots.push(slotId);
        if (!st.wears.some(function (w) { return num(w.pos) === slotId; })) {
          // 解锁槽位后若拥有法器，自动上阵第一件未佩戴法器。
          const worn = st.wears.map(function (w) { return num(w.sutraId); });
          const free = st.list.find(function (x) { return worn.indexOf(num(x.id)) < 0; });
          if (free) st.wears.push({ pos: slotId, sutraId: num(free.id) });
        }
        store.save();
        return [
          { name: "SCRoleSutraUnlockResp", obj: { RoleId: s.player.roleId, SlotId: slotId } },
          { name: "SCRoleSutraListResp", obj: sutraListObj(s) },
          { name: "SCSutraUpdateResp", obj: sutraUpdateObj(s) }
        ];
      },

      CSRoleSutraUpgradeReq: function (ctx, body) {
        const s = store.get();
        const sutraId = num(body && body.SutraId);
        const up = tryUpgradeSutra(s, sutraId);
        if (up) store.save();
        return [
          { name: "SCSutraUpgradeReq", obj: { RoleId: s.player.roleId, SutraId: sutraId } },
          { name: "SCSutraUpdateResp", obj: sutraUpdateObj(s) }
        ];
      },

      CSRoleSutraUpgradeAllReq: function (ctx, body) {
        const s = store.get();
        const st = C.sutraState(s);
        const infos = [];
        st.list.forEach(function (item) {
          const up = tryUpgradeSutra(s, item.id);
          if (up) infos.push(up);
        });
        if (infos.length) store.save();
        return [
          { name: "SCRoleSutraUpgradeAllResp", obj: { UpgradeInfo: infos } },
          { name: "SCSutraUpdateResp", obj: sutraUpdateObj(s) }
        ];
      },

      CSSutraBookUpgradeReq: function (ctx, body) {
        const s = store.get();
        const st = C.sutraState(s);
        const bookId = num(body && body.BookId) || 1;
        let book = st.books.find(function (b) { return num(b.bookId) === bookId; });
        const nextLvl = Math.max(1, num(body && body.Nextlvl) || (book ? num(book.lvl, 1) + 1 : 1));
        if (!book) {
          book = { bookId: bookId, lvl: nextLvl };
          st.books.push(book);
        } else {
          book.lvl = nextLvl;
        }
        store.save();
        return [
          { name: "SCSutraBookUpdateResp", obj: { RoleId: s.player.roleId, Books: st.books.map(function (b) { return { BookId: num(b.bookId), Lvl: num(b.lvl, 1) }; }) } },
          { name: "SCRoleSutraListResp", obj: sutraListObj(s) }
        ];
      },

      CSSutraLotteryReq: function (ctx, body) {
        const s = store.get();
        const st = C.sutraState(s);
        const lotteryId = num(body && body.LotteryId) || 1;
        const multi = !!(body && body.Multi);
        const cnt = multi ? 10 : 1;
        // 优先消耗抽卡券/灵玉，资源不足时仍允许一次抽取以保证流程可玩。
        if (C.hasItem(s, 70, cnt)) C.consumeItem(s, 70, cnt);
        else if (C.hasItem(s, 2, 100 * cnt)) C.consumeItem(s, 2, 100 * cnt);
        const pool = C.table("treasure_tbtreasure").filter(function (r) { return num(r.id) > 0; });
        const rewardIds = [];
        const items = [];
        for (let i = 0; i < cnt; i++) {
          if (!pool.length) break;
          const row = pool[Math.floor(Math.random() * Math.min(pool.length, 20))];
          const id = num(row.id);
          const owned = st.list.find(function (x) { return num(x.id) === id; });
          let rec;
          if (!owned) {
            st.list.push({ id: id, starLvl: num(row.init_star, 1) });
            rewardIds.push(id);
            rec = { ItemId: id, ItemNum: 1 };
          } else if (num(row.debris) > 0) {
            const dId = num(row.debris), dNum = Math.max(1, num(row.debris_num, 10));
            C.grantItems(s, [{ ItemId: dId, ItemNum: dNum }]);
            rec = { ItemId: dId, ItemNum: dNum };
            rewardIds.push(dId);
          } else {
            rewardIds.push(id);
            rec = { ItemId: id, ItemNum: 1 };
          }
          items.push(rec);
        }
        let lot = st.lotterys.find(function (l) { return num(l.lotteryId) === lotteryId; });
        if (!lot) { lot = { lotteryId: lotteryId, sumCnt: 0 }; st.lotterys.push(lot); }
        lot.sumCnt = num(lot.sumCnt) + cnt;
        st.lotteryInfo.totalCount = num(st.lotteryInfo.totalCount) + cnt;
        st.lotteryInfo.levelCount = num(st.lotteryInfo.levelCount) + cnt;
        store.save();
        return [
          { name: "SCSutraLotteryResp", obj: { RoleId: s.player.roleId, RewardIds: rewardIds, Items: items } },
          { name: "SCRoleSutraListResp", obj: sutraListObj(s) }
        ];
      },

      CSSetSutraSlotReq: function (ctx, body) {
        const s = store.get();
        const st = C.sutraState(s);
        const sutraId = num(body && body.SutraId);
        const slotId = num(body && body.SlotId) || 1;
        if (sutraId > 0 && st.list.some(function (x) { return num(x.id) === sutraId; })) {
          st.wears = st.wears.filter(function (w) { return num(w.pos) !== slotId && num(w.sutraId) !== sutraId; });
          st.wears.push({ pos: slotId, sutraId: sutraId });
          if (st.slots.indexOf(slotId) < 0) st.slots.push(slotId);
          store.save();
        }
        return [{ name: "SCSutraUpdateResp", obj: sutraUpdateObj(s) }];
      },

      CSResetSutraSlotReq: function (ctx, body) {
        const s = store.get();
        const st = C.sutraState(s);
        st.wears = [];
        store.save();
        return [{ name: "SCSutraUpdateResp", obj: sutraUpdateObj(s) }];
      },

      CSSetupSutraReq: function (ctx, body) {
        const s = store.get();
        const st = C.sutraState(s);
        const worn = st.wears.map(function (w) { return num(w.sutraId); });
        let pos = 1;
        st.list.forEach(function (item) {
          if (worn.indexOf(num(item.id)) >= 0) return;
          while (st.wears.some(function (w) { return num(w.pos) === pos; })) pos++;
          st.wears.push({ pos: pos, sutraId: num(item.id) });
        });
        store.save();
        return [
          { name: "SCSetupSetraResp", obj: {} },
          { name: "SCSutraUpdateResp", obj: sutraUpdateObj(s) }
        ];
      },

      CSDebrisMergeSutraReq: function (ctx, body) {
        const s = store.get();
        const sutraId = num(body && body.SutraId);
        const up = tryUpgradeSutra(s, sutraId);
        if (up) store.save();
        return [
          { name: "SCSutraUpdateResp", obj: sutraUpdateObj(s) },
          { name: "SCRoleSutraListResp", obj: sutraListObj(s) }
        ];
      },

      CSDebrisMergeSutraAllReq: function (ctx, body) {
        const s = store.get();
        const st = C.sutraState(s);
        const items = [];
        st.list.forEach(function (item) {
          const up = tryUpgradeSutra(s, item.id);
          if (up) items.push({ ItemId: num(item.id), ItemNum: 1 });
        });
        if (items.length) store.save();
        return [
          { name: "SCDebrisMergeSutraAllResp", obj: { Items: items } },
          { name: "SCRoleSutraListResp", obj: sutraListObj(s) }
        ];
      },

      CSGMAddSutraReq: function (ctx, body) {
        const s = store.get();
        const st = C.sutraState(s);
        const list = Array.isArray(body && body.Sutras) ? body.Sutras : [];
        list.forEach(function (x) {
          const id = num(x && x.Id);
          if (!(id > 0)) return;
          const cur = st.list.find(function (v) { return num(v.id) === id; });
          if (cur) cur.starLvl = num(x.StarLvl, cur.starLvl || 1);
          else st.list.push({ id: id, starLvl: num(x.StarLvl, 1) });
        });
        store.save();
        return [{ name: "SCRoleSutraListResp", obj: sutraListObj(s) }];
      },

      CSGMRemoveSutraReq: function (ctx, body) {
        const s = store.get();
        const st = C.sutraState(s);
        const ids = Array.isArray(body && body.SutraIds) ? body.SutraIds.map(num) : [];
        st.list = st.list.filter(function (x) { return ids.indexOf(num(x.id)) < 0; });
        st.wears = st.wears.filter(function (w) { return ids.indexOf(num(w.sutraId)) < 0; });
        store.save();
        return [{ name: "SCRoleSutraListResp", obj: sutraListObj(s) }];
      },

      // ================= 羁绊 =================
      CSVinculoActive: function (ctx, body) {
        const s = store.get();
        const id = num(body && body.VinculoId) || 1;
        const v = ensureVinculo(s, id);
        if (!v.active) {
          v.active = true;
          v.lv = Math.max(1, num(v.lv, 1));
          v.cp = Math.max(num(v.cp), 1000 * num(v.lv, 1));
          store.save();
        }
        return [
          { name: "SCVinculoActive", obj: { VinculoId: id } },
          { name: "SCNtfVinculoInfo", obj: { VinculoMap: vinculoMapObj(s) } }
        ];
      },

      CSVinculoAddExp: function (ctx, body) {
        const s = store.get();
        const id = num(body && body.VinculoId) || 1;
        const v = ensureVinculo(s, id);
        const map = (body && body.CostItemMap) || {};
        const consumed = C.consumeItemMap(s, map);
        const outMap = {};
        let gain = 0;
        if (consumed.ok) {
          consumed.items.forEach(function (it) {
            outMap[it.ItemId] = it.ItemNum;
            gain += it.ItemNum * Math.max(1, C.itemParam(it.ItemId, 0) || 100);
          });
          v.exp = num(v.exp) + gain;
          while (num(v.exp) >= 100 * num(v.lv, 1)) {
            v.exp = num(v.exp) - 100 * num(v.lv, 1);
            v.lv = num(v.lv, 1) + 1;
          }
          v.cp = Math.max(num(v.cp), 1000 * num(v.lv, 1) + num(v.exp));
          if (!v.active) v.active = true;
          store.save();
        } else if (Object.keys(map).length) {
          return [
            { name: "SCVinculoAddExp", obj: { CostItemMap: {}, VinculoId: id } },
            { name: "SCNtfVinculoInfo", obj: { VinculoMap: vinculoMapObj(s) } }
          ];
        }
        return [
          { name: "SCVinculoAddExp", obj: { CostItemMap: outMap, VinculoId: id } },
          { name: "SCNtfVinculoInfo", obj: { VinculoMap: vinculoMapObj(s) } }
        ];
      }
    },
    responseNames: {
      CSPlayerPathTalentAddPointReq: "SCPlayerPathTalentTreeResp",
      CSPlayerPathTalentResetReq: "SCPlayerPathTalentTreeResp",
      CSRoleSutraUpgradeReq: "SCSutraUpgradeReq",
      CSSutraBookUpgradeReq: "SCSutraBookUpdateResp",
      CSSetSutraSlotReq: "SCSutraUpdateResp",
      CSResetSutraSlotReq: "SCSutraUpdateResp",
      CSSetupSutraReq: "SCSetupSetraResp",
      CSDebrisMergeSutraReq: "SCSutraUpdateResp",
      CSGMAddSutraReq: "SCRoleSutraListResp",
      CSGMRemoveSutraReq: "SCRoleSutraListResp"
    }
  };
};
