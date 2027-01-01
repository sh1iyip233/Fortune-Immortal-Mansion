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
    if (!tree.nodes || typeof tree.nodes !== "object") tree.nodes = {};
    if (tree.points === undefined || tree.points === null || !Number.isFinite(Number(tree.points))) {
      tree.points = num(pp.curTalentPoint, 0);
    } else if (num(tree.points) === 0 && Object.keys(tree.nodes).length === 0 && num(pp.curTalentPoint, 0) > 0) {
      // 旧存档 pathTree 初始 points=0，与 playerPath.curTalentPoint 同步，不额外白送点数。
      tree.points = num(pp.curTalentPoint, 0);
    } else {
      tree.points = Math.max(0, num(tree.points));
    }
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
    if (!row) return null;
    const old = Math.max(1, num(item.starLvl, 1));
    const maxLv = Math.max(1, num(row.lv_max, 5));
    if (old >= maxLv) return null;
    const debris = num(row.debris, 0);
    const cost = nextSutraStarCost(row, old);
    if (!(debris > 0) || !(cost > 0) || !C.hasItem(s, debris, cost)) return null;
    if (!C.consumeItem(s, debris, cost)) return null;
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

  // ================= 古宝神游（NewShenYou）=================
  function shenyouRows(type) {
    const t = num(type) || 1;
    return C.table("new_shenyou_tbshenyou").filter(function (r) { return num(r.type) === t; })
      .sort(function (a, b) { return num(a.lvl) - num(b.lvl); });
  }
  function shenyouState(s) {
    if (!s.extras || typeof s.extras !== "object") s.extras = {};
    if (!s.extras.newShenYou || typeof s.extras.newShenYou !== "object") s.extras.newShenYou = {};
    [1, 2].forEach(function (type) {
      const key = String(type);
      if (!s.extras.newShenYou[key]) {
        s.extras.newShenYou[key] = { NextFreeMs: 0, NowShenYouLv: 1, LvRewardTook: [], NormalCnt: 0, YuLongUsedCnt: 0 };
      }
      const it = s.extras.newShenYou[key];
      if (!Array.isArray(it.LvRewardTook)) it.LvRewardTook = [];
    });
    return s.extras.newShenYou;
  }
  function shenyouInfo2Obj(s) {
    const st = shenyouState(s);
    const out = {};
    Object.keys(st).forEach(function (k) {
      const it = st[k];
      out[String(k)] = {
        NextFreeMs: num(it.NextFreeMs),
        NowShenYouLv: num(it.NowShenYouLv, 1),
        LvRewardTook: (it.LvRewardTook || []).map(num),
        NormalCnt: num(it.NormalCnt),
        YuLongUsedCnt: num(it.YuLongUsedCnt)
      };
    });
    return out;
  }
  function shenyouCurCfg(type, lv) {
    const rows = shenyouRows(type);
    if (!rows.length) return null;
    let cur = rows[0];
    for (let i = 0; i < rows.length; i++) { if (num(rows[i].lvl) <= num(lv, 1)) cur = rows[i]; }
    return cur;
  }
  function shenyouNextDayMs() {
    const d = new Date();
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }
  function shenyouPickGroup(cfg, rollIndex) {
    const guarantees = cfg.Guarantees || cfg.guarantees || [];
    for (let i = 0; i < guarantees.length; i++) {
      const g = guarantees[i] || [];
      const th = num(g[0]);
      if (th > 0 && rollIndex > 0 && rollIndex % th === 0) return num(g[1]);
    }
    const ws = (cfg.weight || []).map(function (p) { return [num(p[0]), num(p[1])]; }).filter(function (p) { return p[0] > 0 && p[1] > 0; });
    const sum = ws.reduce(function (a, p) { return a + p[1]; }, 0);
    if (!(sum > 0)) return ws[0] ? ws[0][0] : 0;
    let r = Math.random() * sum;
    for (let i = 0; i < ws.length; i++) { r -= ws[i][1]; if (r <= 0) return ws[i][0]; }
    return ws[ws.length - 1][0];
  }
  function shenyouGrantGroup(s, group, itemsOut) {
    const pool = C.table("new_shenyou_tbshenyoupool").filter(function (p) { return num(p.group) === num(group); });
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    (pick.reward_items || []).forEach(function (pair) {
      const it = { ItemId: num(pair[0]), ItemNum: num(pair[1]) };
      if (!(it.ItemId > 0) || !(it.ItemNum > 0)) return;
      C.grantItems(s, [it]);
      itemsOut.push(it);
    });
  }
  function shenyouBestColor(items) {
    let best = 1;
    (items || []).forEach(function (it) {
      const cfg = C.itemCfg(it.ItemId);
      const col = cfg ? num(cfg.color) : 1;
      if (col > best) best = col;
    });
    return Math.max(1, Math.min(best, 5));
  }

  function sendItemsToRole(targetRoleId, items) {
    const rid = num(targetRoleId);
    if (!(rid > 0)) return false;
    const keys = store.listSaveKeys ? store.listSaveKeys() : [];
    let foundKey = null;
    for (let i = 0; i < keys.length; i++) {
      const st = store.peekSave ? store.peekSave(keys[i]) : null;
      if (st && st.player && num(st.player.roleId) === rid) { foundKey = keys[i]; break; }
    }
    if (!foundKey) return false;
    const list = (Array.isArray(items) ? items : []).map(function (it) {
      return { ItemId: num(it.ItemId), ItemNum: num(it.ItemNum) };
    }).filter(function (it) { return it.ItemId > 0 && it.ItemNum > 0; });
    if (!list.length) return false;
    return store.runWithSave(foundKey, function () {
      const st = store.get();
      if (!st) return false;
      C.grantItems(st, list);
      store.save();
      return true;
    });
  }

  return {
    pathInfoObj: pathInfoObj,
    talentTreeObj: talentTreeObj,
    sutraListObj: sutraListObj,
    vinculoMapObj: vinculoMapObj,
    shenyouInfo2Obj: shenyouInfo2Obj,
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
        let points = Math.max(0, num(tree.points));
        const allRows = C.table("talent_tbtalent");
        const rows = nodeId > 0 ? allRows.filter(function (r) {
          return num(r.group) === nodeId || num(r.id) === nodeId;
        }) : [];
        if (nodeId > 0 && rows.length && points > 0) {
          const maxLv = rows.reduce(function (m, r) { return Math.max(m, num(r.level, 1)); }, 1);
          const cur = num(tree.nodes[String(nodeId)]);
          const nextRow = rows.find(function (r) { return num(r.level) === cur + 1; }) || null;
          let prereqOk = !!nextRow;
          if (nextRow) {
            (Array.isArray(nextRow.unlock_talent) ? nextRow.unlock_talent : []).forEach(function (rawId) {
              const pre = allRows.find(function (r) { return num(r.id) === num(rawId); });
              if (!pre) return;
              if (num(pre.group) === nodeId) {
                if (cur < num(pre.level, 0)) prereqOk = false;
              } else if (num(tree.nodes[String(num(pre.group))]) < num(pre.level, 0)) {
                prereqOk = false;
              }
            });
          }
          if (cur < maxLv && prereqOk) {
            tree.nodes[String(nodeId)] = cur + 1;
            points -= 1;
            tree.points = points;
            pp.curTalentPoint = points;
            pp.maxTalentPoint = Math.max(num(pp.maxTalentPoint), points);
            store.save();
          }
        }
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
        const used = Object.keys(tree.nodes || {}).reduce(function (sum, k) { return sum + num(tree.nodes[k]); }, 0);
        const retNoChange = function () {
          return [
            { name: "SCPlayerPathTalentTreeResp", obj: talentTreeObj(s, pp.curPathId) },
            { name: "SCPlayerPathInfoResp", obj: { PathInfo: pathInfoObj(s) } }
          ];
        };
        if (used <= 0) return retNoChange();
        const nowSec = Math.floor(Date.now() / 1000);
        if (num(pp.talentResetCdEndTimeSec) > nowSec) return retNoChange();
        const constRows = C.table("constant_tbconstant");
        const constRow = Array.isArray(constRows) ? (constRows[0] || {}) : (constRows || {});
        const costItems = C.pairListToItems(constRow.major_remake_cost_item || constRow.majorRemakeCostItem || []);
        if (!costItems.length || !costItems.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) {
          return [
            { name: "SCPlayerPathTalentTreeResp", obj: talentTreeObj(s, pp.curPathId) },
            { name: "SCPlayerPathInfoResp", obj: { PathInfo: pathInfoObj(s) } },
            C.api.itemListPush(s)
          ];
        }
        costItems.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
        tree.nodes = {};
        tree.points = num(tree.points) + used;
        pp.curTalentPoint = num(tree.points);
        const cdSec = Math.max(0, num(constRow.major_remake_cd_time, num(constRow.majorRemakeCdTime, 43200)));
        pp.talentResetCdEndTimeSec = nowSec + cdSec;
        store.save();
        return [
          { name: "SCPlayerPathTalentTreeResp", obj: talentTreeObj(s, pp.curPathId) },
          { name: "SCPlayerPathInfoResp", obj: { PathInfo: pathInfoObj(s) } },
          C.api.itemListPush(s)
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
        const sent = {};
        const payload = [];
        let total = 0;
        Object.keys(map).forEach(function (k) {
          const n = Math.floor(num(map[k]));
          const id = num(k);
          if (id > 0 && n > 0) {
            sent[id] = (sent[id] || 0) + n;
            payload.push({ ItemId: id, ItemNum: n });
            total += n;
          }
        });
        if (!(target > 0) || target === num(s.player.roleId) || !payload.length || !payload.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) {
          return [{ name: "SCPlayerPathSendPillResp", obj: { SendPillCount: 0, PillId2Count: {}, TargetRoleId: target } }];
        }
        if (!sendItemsToRole(target, payload)) {
          return [{ name: "SCPlayerPathSendPillResp", obj: { SendPillCount: 0, PillId2Count: {}, TargetRoleId: target } }];
        }
        payload.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
        C.playerPath(s).sendPillCount = num(C.playerPath(s).sendPillCount) + total;
        store.save();
        return [
          { name: "SCPlayerPathSendPillResp", obj: { SendPillCount: total, PillId2Count: sent, TargetRoleId: target } },
          api.itemListPush(s)
        ];
      },

      CSPlayerPathSendPillBySkillReq: function (ctx, body) {
        const s = store.get();
        const itemId = num(body && body.PillItemId);
        const selfId = num(s.player.roleId);
        const targets = Array.isArray(body && body.TargetRoleId)
          ? body.TargetRoleId.map(num).filter(function (n) { return n > 0 && n !== selfId; })
          : [];
        let count = 0;
        const deliveredTargets = [];
        if (itemId > 0 && targets.length) {
          const have = num(s.items && s.items[String(itemId)]);
          const maxSend = Math.min(have, targets.length);
          for (let i = 0; i < targets.length && count < maxSend; i++) {
            const tid = targets[i];
            if (deliveredTargets.indexOf(tid) >= 0) continue;
            if (sendItemsToRole(tid, [{ ItemId: itemId, ItemNum: 1 }])) {
              count += 1;
              deliveredTargets.push(tid);
            }
          }
          if (count > 0) {
            C.consumeItem(s, itemId, count);
            C.playerPath(s).sendPillCount = num(C.playerPath(s).sendPillCount) + count;
            store.save();
          }
        }
        const out = [{
          name: "SCPlayerPathSendPillBySkillResp",
          obj: {
            SendPillCount: count,
            PillId2Count: count > 0 ? (function () { const o = {}; o[itemId] = count; return o; })() : {},
            TargetRoleId: deliveredTargets
          }
        }];
        if (count > 0) C.pushItems(s, out);
        return out;
      },

      // ================= 神通 =================
      CSRoleShenTongInit: function (ctx, body) {
        const s = store.get();
        const id = num(body && body.ShenTongId);
        if (id > 0 && shenTongValid(id)) {
          const st = api.ensureShentong(s);
          if (!st.list.some(function (x) { return num(x.shenTongId) === id; })) {
            const row = shenTongRows().find(function (r) { return num(r.id) === id; });
            if (row) {
              const debris = num(row.debris_id);
              const need = Math.max(0, num(row.debris_num, 10));
              const costOk = debris > 0 && need > 0
                ? (C.hasItem(s, debris, need) && C.consumeItem(s, debris, need))
                : (debris <= 0 || need <= 0);
              if (costOk) {
                st.list.push({ shenTongId: id, level: 1 });
                store.save();
              }
            }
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
            const costs = C.pairListToItems(next.cost || []);
            if (costs.length && costs.every(function (c) { return C.hasItem(s, c.ItemId, c.ItemNum); })) {
              costs.forEach(function (c) { C.consumeItem(s, c.ItemId, c.ItemNum); });
              item.level = num(next.level, cur + 1);
              store.save();
            }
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
        const bookId = num(body && body.BookId) || 201;
        let book = st.books.find(function (b) { return num(b.bookId) === bookId; });
        const curLvl = book ? Math.max(1, num(book.lvl, 1)) : 0;
        const nextLvl = curLvl + 1;
        const targetRow = C.table("treasure_tbtreasurebook").find(function (r) {
          return num(r.book_id) === bookId && num(r.book_lv) === nextLvl;
        }) || null;
        if (targetRow) {
          const reqIds = Array.isArray(targetRow.treasure) ? targetRow.treasure.map(num) : [];
          const starSum = st.list.reduce(function (sum, x) {
            if (reqIds.indexOf(num(x.id)) >= 0) return sum + Math.max(0, num(x.starLvl, 1));
            return sum;
          }, 0);
          if (starSum >= num(targetRow.num_min, 0)) {
            if (!book) {
              book = { bookId: bookId, lvl: nextLvl };
              st.books.push(book);
            } else {
              book.lvl = nextLvl;
            }
            store.save();
          }
        }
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
        // 优先消耗配置抽卡材料/抽卡券/灵玉，材料不足时拒绝抽奖。
        const constRows = C.table("constant_tbconstant");
        const constRow = Array.isArray(constRows) ? (constRows[0] || {}) : (constRows || {});
        const cfgCost = C.pairListToItems(cnt >= 10 ? (constRow.sutra_lottery_10_consume || []) : (constRow.sutra_lottery_1_cosume || []));
        const canPayCfg = cfgCost.length && cfgCost.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); });
        const canPay70 = C.hasItem(s, 70, cnt);
        const canPay2 = C.hasItem(s, 2, 100 * cnt);
        if (canPayCfg) {
          cfgCost.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
        } else if (canPay70) {
          C.consumeItem(s, 70, cnt);
        } else if (canPay2) {
          C.consumeItem(s, 2, 100 * cnt);
        } else {
          return [
            { name: "SCSutraLotteryResp", obj: { RoleId: s.player.roleId, RewardIds: [], Items: [] } },
            { name: "SCRoleSutraListResp", obj: sutraListObj(s) },
            C.api.itemListPush(s)
          ];
        }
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
        const out = [
          { name: "SCSutraLotteryResp", obj: { RoleId: s.player.roleId, RewardIds: rewardIds, Items: items } },
          { name: "SCRoleSutraListResp", obj: sutraListObj(s) }
        ];
        if (items.length) C.pushItems(s, out);
        return out;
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
      },

      // ================= 古宝神游 =================
      CSNewShenYouClick: function (ctx, body) {
        const s = store.get();
        const st = shenyouState(s);
        const type = num(body && body.Type) || 1;
        const cnt = Math.max(1, Math.min(100, num(body && body.ClickCnt) || 1));
        const info = st[String(type)];
        const cfg = shenyouCurCfg(type, info.NowShenYouLv);
        const out = [];
        if (!cfg) {
          return [{ name: "SCNewShenYouClick", obj: { Items: [], Type: type, BestColor: 1 } }];
        }
        const consume = (cfg.consume || [])[0] || [];
        const costItem = num(consume[0]);
        const costCount = Math.max(1, num(consume[1], 1)) * cnt;
        const now = Date.now();
        const free = num(info.NextFreeMs) <= now && cnt === 1;
        if (free) {
          info.NextFreeMs = shenyouNextDayMs();
        } else if (costItem > 0) {
          if (!C.hasItem(s, costItem, costCount)) {
            out.push({ name: "SCNewShenYouClick", obj: { Items: [], Type: type, BestColor: 1 } });
            out.push({ name: "SCNewShenYouInfo2", obj: { Infos: shenyouInfo2Obj(s) } });
            return out;
          }
          C.consumeItem(s, costItem, costCount);
        }
        const items = [];
        for (let i = 1; i <= cnt; i++) {
          const total = num(info.NormalCnt) + i;
          const group = shenyouPickGroup(cfg, total);
          if (group > 0) shenyouGrantGroup(s, group, items);
        }
        info.NormalCnt = num(info.NormalCnt) + cnt;
        if (!Array.isArray(info.LvRewardTook)) info.LvRewardTook = [];
        store.save();
        out.push({ name: "SCNewShenYouClick", obj: { Items: items, Type: type, BestColor: shenyouBestColor(items) } });
        if (items.length) C.pushItems(s, out);
        out.push({ name: "SCNewShenYouInfo2", obj: { Infos: shenyouInfo2Obj(s) } });
        const changed = typeof api.evaluateTasks === "function" ? api.evaluateTasks(s) : [];
        if (changed.length) store.save();
        const push = changed.length && typeof api.taskChangedPush === "function" ? api.taskChangedPush(s, changed) : null;
        if (push) out.push(push);
        return out;
      },
      CSNewShenYouDragonClick: function (ctx, body) {
        const s = store.get();
        const st = shenyouState(s);
        const type = num(body && body.Type) || 1;
        const cnt = Math.max(1, Math.min(100, num(body && body.ClickCnt) || 1));
        const info = st[String(type)];
        const cfg = shenyouCurCfg(type, info.NowShenYouLv);
        const out = [];
        if (!cfg) return [{ name: "SCNewShenYouDragonClick", obj: { Items: [], Type: type, BestColor: 1 } }];
        const superG = cfg.super_divine_guarantees || cfg.superDivineGuarantees || [];
        const need = num(superG[0] && superG[0][0], 50);
        const group = num(superG[0] && superG[0][1]);
        if (num(info.NormalCnt) - num(info.YuLongUsedCnt) < need || !(group > 0)) {
          out.push({ name: "SCNewShenYouDragonClick", obj: { Items: [], Type: type, BestColor: 1 } });
          out.push({ name: "SCNewShenYouInfo2", obj: { Infos: shenyouInfo2Obj(s) } });
          return out;
        }
        info.YuLongUsedCnt = num(info.YuLongUsedCnt) + need;
        const items = [];
        for (let i = 0; i < cnt; i++) shenyouGrantGroup(s, group, items);
        store.save();
        out.push({ name: "SCNewShenYouDragonClick", obj: { Items: items, Type: type, BestColor: shenyouBestColor(items) } });
        if (items.length) C.pushItems(s, out);
        out.push({ name: "SCNewShenYouInfo2", obj: { Infos: shenyouInfo2Obj(s) } });
        return out;
      },
      CSNewShenYouLvUp: function (ctx, body) {
        const s = store.get();
        const st = shenyouState(s);
        const type = num(body && body.Type) || 1;
        const info = st[String(type)];
        const rows = shenyouRows(type);
        const cur = shenyouCurCfg(type, info.NowShenYouLv);
        const out = [];
        const next = rows.find(function (r) { return num(r.lvl) === num(info.NowShenYouLv, 1) + 1; });
        if (!cur || !next || num(info.NormalCnt) < num(cur.exp, 0)) {
          out.push({ name: "SCNewShenYouLvUp", obj: { Items: [], Type: type } });
          return out;
        }
        info.NowShenYouLv = num(info.NowShenYouLv, 1) + 1;
        if (info.LvRewardTook.indexOf(info.NowShenYouLv) < 0) info.LvRewardTook.push(info.NowShenYouLv);
        const items = [];
        C.grantItems(s, ((cur.reward || []).map(function (p) { return { ItemId: num(p[0]), ItemNum: num(p[1]) }; })), items);
        store.save();
        out.push({ name: "SCNewShenYouLvUp", obj: { Items: items, Type: type } });
        if (items.length) C.pushItems(s, out);
        out.push({ name: "SCNewShenYouInfo2", obj: { Infos: shenyouInfo2Obj(s) } });
        return out;
      }
    },
    responseNames: {
      CSNewShenYouClick: "SCNewShenYouClick",
      CSNewShenYouDragonClick: "SCNewShenYouDragonClick",
      CSNewShenYouLvUp: "SCNewShenYouLvUp",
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
