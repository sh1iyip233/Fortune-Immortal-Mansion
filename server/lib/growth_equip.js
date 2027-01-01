"use strict";
/* 主角装备深化 / 本命法宝 / 至宝 */

module.exports = function createEquipHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function gearLevel(g) {
    const n = Number(g && g.level);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  }

  function gear3Obj(g) {
    const list = api.gear3ListObj({ gears: [g] });
    return list[0] || { Uid: num(g.uid), CfgId: num(g.cfgId), Exp: 0, ForgeLevel: gearLevel(g), Locked: false, FairyCfgId: num(g.fairyCfgId), Combat: 0 };
  }

  function consumeEnhanceInputs(s, body, materials, targetGear) {
    const used = [];
    const costItem = body && body.Items && typeof body.Items === "object" ? body.Items : {};
    Object.keys(costItem).forEach(function (k) {
      const n = num(costItem[k]);
      if (n > 0) C.consumeItem(s, num(k), n);
    });
    Object.keys(costItem).forEach(function (k) { if (num(costItem[k]) > 0) used.push(num(k)); });
    (materials || []).forEach(function (uid) {
      const m = (s.gears || []).find(function (g) { return num(g.uid) === num(uid) && g !== targetGear; });
      if (!m) return;
      const idx = s.gears.indexOf(m);
      if (idx >= 0) s.gears.splice(idx, 1);
      used.push(num(uid));
    });
    return used;
  }

  // ---------- FaBao helpers ----------
  function faBaoRowById(id) {
    return C.table("majorrole_tbmrolelevel").find(function (r) { return num(r.id) === num(id); }) || null;
  }
  function faBaoRowByLevel(level) {
    return C.table("majorrole_tbmrolelevel").find(function (r) { return num(r.level) === num(level); })
      || C.table("majorrole_tbmrolelevel")[0] || null;
  }
  function faBaoStruct(s) {
    const f = C.fabaoState(s);
    return {
      CfgId: num(f.cfgId, 100001),
      Schedule: num(f.schedule, 0),
      SkinInUse: num(f.skinInUse),
      RefineCntLeft: num(f.refineCntLeft)
    };
  }
  function isDefaultSkin(skinId) {
    return num(skinId) === 0 || num(skinId) === 1;
  }
  function skinState(s, skinId) {
    const f = C.fabaoState(s);
    const key = String(num(skinId));
    if (!f.skins[key]) {
      const row = C.table("majorrole_tbmroleskin").find(function (r) { return num(r.id) === num(skinId); });
      f.skins[key] = {
        skinId: num(skinId),
        nickName: row ? (row.name || "") : "",
        owned: isDefaultSkin(skinId),
        successRate: 100,
        refineTimes: 0,
        refineEndTS: 0,
        nameChangeCnt: 0,
        refineSuccessCnt: 0
      };
    }
    if (isDefaultSkin(skinId)) f.skins[key].owned = true;
    return f.skins[key];
  }
  function skinObj(sk) {
    return {
      SkinId: num(sk.skinId),
      SkinNickName: sk.nickName || "",
      IsOwned: isDefaultSkin(sk.skinId) || !!sk.owned,
      SuccessRate: num(sk.successRate, 100),
      RefineTimes: num(sk.refineTimes),
      RefineEndTS: num(sk.refineEndTS),
      NameChangeCnt: num(sk.nameChangeCnt),
      RefineSuccessCnt: num(sk.refineSuccessCnt)
    };
  }
  function allSkins(s) {
    const f = C.fabaoState(s);
    const out = {};
    C.table("majorrole_tbmroleskin").forEach(function (r) {
      out[num(r.id)] = skinObj(skinState(s, r.id));
    });
    Object.keys(f.skins).forEach(function (k) { out[num(k)] = skinObj(f.skins[k]); });
    return out;
  }
  function diamondListObj(f) {
    return (f.diamonds || []).map(function (d) { return { CfgId: num(d.cfgId), Exp: num(d.exp) }; });
  }
  function faBaoAttrs(s) {
    const f = C.fabaoState(s);
    const row = faBaoRowById(f.cfgId) || faBaoRowByLevel(1);
    const props = {};
    const own = row && Array.isArray(row.own_attr) ? row.own_attr : [];
    own.forEach(function (p) {
      if (Array.isArray(p) && num(p[0]) > 0) props[num(p[0])] = num(p[1]);
    });
    const details = {};
    // attr_to_fairy_rate 在配置里是 [[attrId, rate], ...] 数组，proto 字段是
    // map<int32,int64>，必须转换为对象 map，否则客户端查不到率值。
    const rate = {};
    const rawRate = row && row.attr_to_fairy_rate;
    if (Array.isArray(rawRate)) {
      rawRate.forEach(function (p) {
        if (Array.isArray(p) && num(p[0]) > 0) rate[num(p[0])] = num(p[1]);
      });
    } else if (rawRate && typeof rawRate === "object") {
      Object.keys(rawRate).forEach(function (k) {
        if (num(k) > 0) rate[num(k)] = num(rawRate[k]);
      });
    }
    return { props: props, details: details, rate: rate };
  }
  function faBaoInfoObj(s) {
    const f = C.fabaoState(s);
    const attrs = faBaoAttrs(s);
    const detailMap = {};
    detailMap[1] = { Props: attrs.props };
    return {
      RoleId: num(s.player && s.player.roleId),
      FaBao: faBaoStruct(s),
      FaBaoDiamondList: diamondListObj(f),
      Attrs: { Props: attrs.props },
      AttrDetails: detailMap,
      Skins: allSkins(s),
      AttrToFairyRate: attrs.rate
    };
  }

  // ---------- ZhiBao helpers ----------
  function zhibaoCfgRows() { return C.table("vip_tbzhibao"); }
  function zhibaoCfg(cfgId) {
    return zhibaoCfgRows().find(function (r) { return num(r.id) === num(cfgId); }) || null;
  }
  function zhibaoLvRows(cfgId) {
    return C.table("vip_tbzhibaolv").filter(function (r) { return num(r.zhibao_id) === num(cfgId); })
      .sort(function (a, b) { return num(a.lvl) - num(b.lvl); });
  }
  function zhibaoLvRow(cfgId, lvl) {
    return zhibaoLvRows(cfgId).find(function (r) { return num(r.lvl) === num(lvl); }) || null;
  }
  function zhibaoDivineRows() {
    return C.table("vip_tbzhibaodivine").filter(function (r) { return num(r && r.id) > 0; })
      .slice().sort(function (a, b) { return num(a.id) - num(b.id); });
  }
  function zhibaoOwnedByCfg(s, zid) {
    const id = num(zid);
    if (!(id > 0)) return false;
    if (C.zhibaoState(s).some(function (x) { return num(x.cfgId) === id; })) return true;
    const cfg = zhibaoCfg(id);
    if (!cfg) return false;
    const ownItemId = num(cfg.item_id);
    return ownItemId > 0 && C.hasItem(s, ownItemId, 1);
  }
  function pickLotteryRow(s, curId) {
    const rows = zhibaoDivineRows();
    if (!rows.length) return null;
    const cur = rows.find(function (r) { return num(r.id) === num(curId); }) || null;
    if (cur && !zhibaoOwnedByCfg(s, cur.zhibao_id)) return cur;
    // 当前档位的至宝已拥有：优先切到编号更大的未拥有档位，再回绕到任意未拥有档位。
    if (cur) {
      const next = rows.find(function (r) { return num(r.id) > num(cur.id) && !zhibaoOwnedByCfg(s, r.zhibao_id); });
      if (next) return next;
      const rest = rows.find(function (r) { return !zhibaoOwnedByCfg(s, r.zhibao_id); });
      return rest || cur;
    }
    // 旧存档 cfgId=0 / 非法值：从第一个未拥有的档位开始；没有则回到首档。
    return rows.find(function (r) { return !zhibaoOwnedByCfg(s, r.zhibao_id); }) || rows[0];
  }
  // 规范化 s.zhibaoLottery：CfgId 必须命中 vip_tbzhibaodivine 的合法档位。
  function normalizeLottery(s) {
    C.zhibaoState(s);
    const l = s.zhibaoLottery;
    const prevId = num(l.cfgId);
    const row = pickLotteryRow(s, prevId);
    const now = Date.now();
    if (!row) {
      l.cfgId = 1;
      if (!(num(l.startTime) > 0)) l.startTime = now;
      l.freeCnt = Math.max(0, Math.floor(num(l.freeCnt)));
      return { row: null, state: l };
    }
    const nextId = num(row.id);
    if (prevId !== nextId) {
      l.cfgId = nextId;
      // 切换档位（含旧存档 0→合法档位）后重置本档免费抽计数与起始时间。
      l.freeCnt = 0;
      if (!(num(l.startTime) > 0) || !(prevId > 0)) l.startTime = now;
    }
    if (!(num(l.startTime) > 0)) l.startTime = now;
    l.freeCnt = Math.max(0, Math.floor(num(l.freeCnt)));
    return { row: row, state: l };
  }
  function zhibaoFreeDrawCnt(s, row) {
    if (!row) return 0;
    const limit = (!zhibaoOwnedByCfg(s, row.zhibao_id) && num(s.items && s.items["40"]) >= num(row.exp)) ? 1 : 0;
    const used = Math.floor(num(s.zhibaoLottery && s.zhibaoLottery.freeCnt));
    return Math.max(0, limit - Math.max(0, used));
  }

  // ---------- Gear / Gem helpers ----------
  function gearCfgRow(cfgId) {
    if (typeof api.gearCfgById === "function") {
      const row = api.gearCfgById(cfgId);
      if (row) return row;
    }
    return C.table("fairygear_tbfairygear").find(function (r) { return num(r.id) === num(cfgId); }) || null;
  }
  function gearEnhRows(group) {
    return C.table("fairygear_tbfairygearenhance")
      .filter(function (r) { return num(r.groupid) === num(group); })
      .sort(function (a, b) { return num(a.level) - num(b.level); });
  }
  function gearEnhRow(group, level) {
    return gearEnhRows(group).find(function (r) { return num(r.level) === num(level); }) || null;
  }
  function gearForgeRows(group) {
    return C.table("fairygear_tbfairygearforge")
      .filter(function (r) { return num(r.groupid) === num(group); })
      .sort(function (a, b) { return num(a.star) - num(b.star) || num(a.stage) - num(b.stage); });
  }
  function gearForgeRow(group, star, stage) {
    return gearForgeRows(group).find(function (r) { return num(r.star) === num(star) && num(r.stage) === num(stage); }) || null;
  }
  function gemRows() { return C.table("majorrole_tbmrolegem"); }
  function gemRowById(id) {
    return gemRows().find(function (r) { return num(r.id) === num(id); }) || null;
  }
  function gemRowsByType(type) {
    return gemRows().filter(function (r) { return num(r.type) === num(type); })
      .sort(function (a, b) { return num(a.level) - num(b.level); });
  }
  function nextGemRow(row) {
    if (!row) return null;
    return gemRowsByType(row.type).find(function (r) { return num(r.level) === num(row.level) + 1; }) || null;
  }
  function planGemAdvance(s, needed, preferredMap) {
    const avail = [];
    const mapKeys = preferredMap && typeof preferredMap === "object"
      ? Object.keys(preferredMap).filter(function (k) { return num(preferredMap[k]) > 0 && num(k) > 0; })
      : [];
    if (mapKeys.length) {
      let ok = true;
      mapKeys.forEach(function (k) {
        const id = num(k), n = Math.floor(num(preferredMap[k]));
        if (!C.hasItem(s, id, n)) { ok = false; return; }
        avail.push({ id: id, count: n, per: Math.max(1, num((gemRowById(id) || {}).exp, 0) || 1) });
      });
      if (!ok) return { ok: false, plan: [], gain: 0 };
    } else {
      Object.keys(s.items || {}).forEach(function (k) {
        const id = num(k), n = Math.floor(num(s.items[k]));
        if (n > 0 && id > 0 && C.itemFuncType(id) === 23) {
          avail.push({ id: id, count: n, per: Math.max(1, num((gemRowById(id) || {}).exp, 0) || 1) });
        }
      });
    }
    avail.sort(function (a, b) { return b.per - a.per; });
    const totalGain = avail.reduce(function (sum, a) { return sum + a.per * a.count; }, 0);
    if (totalGain < needed) return { ok: false, plan: [], gain: 0 };
    const plan = [];
    let gain = 0;
    for (let i = 0; i < avail.length && gain < needed; i++) {
      const a = avail[i];
      const take = Math.min(a.count, Math.max(1, Math.ceil((needed - gain) / a.per)));
      plan.push({ ItemId: a.id, ItemNum: take });
      gain += take * a.per;
    }
    return { ok: true, plan: plan, gain: gain };
  }
  function refineRowForSkin(skinId) {
    return C.table("majorrole_tbmrolerefining").find(function (r) { return num(r.id) === num(skinId); }) || null;
  }

  function ensureZhibao(s, cfgId, autoAdd) {
    const list = C.zhibaoState(s);
    const id = num(cfgId) || 1;
    let z = list.find(function (x) { return num(x.cfgId) === id; });
    if (!z && autoAdd) {
      const cfg = zhibaoCfg(id);
      if (cfg) {
        // 优先消耗对应的至宝激活道具；没有道具时仍然允许创建，保证单机流程可体验。
        const itemId = num(cfg.item_id) || num(cfg.auto_use_item);
        if (itemId > 0 && C.hasItem(s, itemId, 1)) C.consumeItem(s, itemId, 1);
        z = {
          cfgId: id,
          lvl: 0,
          energy: num((zhibaoLvRow(id, 0) || {}).energy_cap, 200),
          lastRecoveryEnergyTime: Date.now(),
          lastChargeEnergyTime: 0,
          chargeEnergyCnt: 0,
          createdAt: Date.now()
        };
        list.push(z);
      }
    }
    return z || null;
  }
  function recoverZhibao(s, z) {
    if (!z) return;
    const row = zhibaoLvRow(z.cfgId, num(z.lvl)) || zhibaoLvRow(z.cfgId, 0) || {};
    const cap = Math.max(1, num(row.energy_cap, 200));
    const recoverPerMin = Math.max(0, num(row.recover, 5));
    const nowMs = Date.now();
    const last = num(z.lastRecoveryEnergyTime, nowMs);
    if (num(z.energy) < cap && recoverPerMin > 0 && nowMs > last) {
      const mins = Math.floor((nowMs - last) / 60000);
      if (mins > 0) {
        z.energy = Math.min(cap, num(z.energy) + mins * recoverPerMin);
        z.lastRecoveryEnergyTime = last + mins * 60000;
      }
    } else if (num(z.energy) >= cap) {
      z.lastRecoveryEnergyTime = nowMs;
    }
  }
  function zhibaoObj(z) {
    return {
      CfgId: num(z.cfgId),
      Lvl: num(z.lvl),
      Energy: num(z.energy),
      LastRecoveryEnergyTime: num(z.lastRecoveryEnergyTime),
      LastChargeEnergyTime: num(z.lastChargeEnergyTime),
      ChargeEnergyCnt: num(z.chargeEnergyCnt)
    };
  }
  function lotteryObj(s) {
    const info = normalizeLottery(s);
    return {
      CfgId: info.row ? num(info.row.id) : 1,
      StartTime: num(info.state.startTime),
      FreeCnt: Math.max(0, Math.floor(num(info.state.freeCnt)))
    };
  }
  function zhibaoListObj(s) {
    const list = C.zhibaoState(s);
    list.forEach(function (z) { recoverZhibao(s, z); });
    return list.map(zhibaoObj);
  }

  return {
    handlers: {
      // ================= 装备深化 =================
      CSGearEnhanceReq: function (ctx, body) {
        const s = store.get();
        const uid = num(body && body.GearUid);
        const g = (s.gears || []).find(function (x) { return num(x.uid) === uid; });
        let costGear = [];
        if (g) {
          const cfg = gearCfgRow(g.cfgId);
          const group = cfg ? num(cfg.enhanceGroup) : 0;
          const rows = group ? gearEnhRows(group) : [];
          const maxLv = rows.reduce(function (m, r) { return Math.max(m, num(r.level)); }, 0);
          const curLv = gearLevel(g);
          const row = group ? gearEnhRow(group, curLv) : null;
          const costs = row ? C.pairListToItems(row.cost || []) : [];
          const reqItems = body && body.Items && typeof body.Items === "object" ? body.Items : {};
          const reqKeys = Object.keys(reqItems).filter(function (k) { return num(reqItems[k]) > 0; });
          const extraKeys = reqKeys.filter(function (k) {
            return !costs.some(function (c) { return num(c.ItemId) === num(k); });
          });
          const materials = Array.isArray(body && body.Materials) ? body.Materials.map(num) : [];
          const materialGears = [];
          let materialsOk = true;
          materials.forEach(function (muid) {
            const m = (s.gears || []).find(function (x) { return num(x.uid) === muid && x !== g; });
            if (!m) { materialsOk = false; return; }
            if (materialGears.indexOf(m) < 0) materialGears.push(m);
          });
          const configOk = !!(group && curLv < maxLv && row && costs.length);
          const extraOk = extraKeys.every(function (k) { return C.hasItem(s, num(k), num(reqItems[k])); });
          if (configOk && materialsOk && extraOk && costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) {
            costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
            extraKeys.forEach(function (k) { C.consumeItem(s, num(k), num(reqItems[k])); });
            materialGears.forEach(function (m) {
              const idx = s.gears.indexOf(m);
              if (idx >= 0) s.gears.splice(idx, 1);
              costGear.push(num(m.uid));
            });
            g.level = curLv + 1;
            api.evaluateTasks(s);
            store.save();
          }
        }
        return [
          { name: "SCGearEnhanceResp", obj: { Gear: g ? gear3Obj(g) : {}, CostGear: costGear } },
          { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
          { name: "SCGearStructListResp", obj: { GearList: api.gear3ListObj(s) } },
          api.itemListPush(s)
        ];
      },

      CSGearForgeReq: function (ctx, body) {
        const s = store.get();
        const uid = num(body && body.GearUid);
        const g = (s.gears || []).find(function (x) { return num(x.uid) === uid; });
        let costGear = [];
        if (g) {
          const cfg = gearCfgRow(g.cfgId);
          const group = cfg ? num(cfg.forgeGroup) : 0;
          const rows = group ? gearForgeRows(group) : [];
          const curStar = num(g.star), curStage = num(g.stage);
          const cur = rows.find(function (r) { return num(r.star) === curStar && num(r.stage) === curStage; }) || null;
          const next = rows.find(function (r) {
            return (num(r.star) === curStar && num(r.stage) === curStage + 1) ||
              (num(r.star) === curStar + 1 && num(r.stage) === 0);
          }) || null;
          const costs = cur ? C.pairListToItems(cur.cost || []) : [];
          const materials = Array.isArray(body && body.Materials) ? body.Materials.map(num) : [];
          const materialGears = [];
          let materialsOk = true;
          materials.forEach(function (muid) {
            const m = (s.gears || []).find(function (x) { return num(x.uid) === muid && x !== g; });
            if (!m) { materialsOk = false; return; }
            if (materialGears.indexOf(m) < 0) materialGears.push(m);
          });
          if (group && cur && next && materialsOk && costs.length && costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) {
            costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
            materialGears.forEach(function (m) {
              const idx = s.gears.indexOf(m);
              if (idx >= 0) s.gears.splice(idx, 1);
              costGear.push(num(m.uid));
            });
            g.star = num(next.star);
            g.stage = num(next.stage);
            api.evaluateTasks(s);
            store.save();
          }
        }
        return [
          { name: "SCGearForgeResp", obj: { Gear: g ? gear3Obj(g) : {}, CostGear: costGear } },
          { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
          { name: "SCGearStructListResp", obj: { GearList: api.gear3ListObj(s) } },
          api.itemListPush(s)
        ];
      },


      CSGearLockReq: function (ctx, body) {
        const s = store.get();
        const uid = num(body && body.GearUid);
        const g = (s.gears || []).find(function (x) { return num(x.uid) === uid; });
        if (g) { g.locked = !!(body && body.Lock); store.save(); }
        return [{ name: "SCGearLockResp", obj: { Gear: g ? gear3Obj(g) : {} } }];
      },

      CSGearReforgeReq: function (ctx, body) {
        const s = store.get();
        const uid = num(body && body.GearUid);
        const g = (s.gears || []).find(function (x) { return num(x.uid) === uid; });
        const items = [];
        if (g) {
          const rowsConst = C.table("constant_tbconstant");
          const constRow = Array.isArray(rowsConst) ? (rowsConst[0] || {}) : (rowsConst || {});
          const enhance = !!body.Enhance;
          const forge = !!body.Forge;
          const lv = gearLevel(g);
          const star = num(g.star), stage = num(g.stage);
          const wantEnhance = enhance && lv > 0;
          const wantForge = forge && (star > 0 || stage > 0);
          const rawCostList = [];
          if (wantEnhance) rawCostList.push.apply(rawCostList, C.pairListToItems(constRow.godGear_enhance_reforge_comsume || []));
          if (wantForge) rawCostList.push.apply(rawCostList, C.pairListToItems(constRow.godGear_forge_reforge_comsume || []));
          const mergedCost = {};
          rawCostList.forEach(function (it) {
            if (it.ItemId > 0 && it.ItemNum > 0) mergedCost[String(it.ItemId)] = (mergedCost[String(it.ItemId)] || 0) + it.ItemNum;
          });
          const costList = Object.keys(mergedCost).map(function (k) { return { ItemId: num(k), ItemNum: mergedCost[k] }; });
          const affordable = costList.length > 0 && costList.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); });
          if ((wantEnhance || wantForge) && affordable) {
            costList.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
            const cfg = gearCfgRow(g.cfgId);
            if (wantEnhance) {
              const group = cfg ? num(cfg.enhanceGroup) : 0;
              const row = group ? gearEnhRow(group, lv) : null;
              if (row && Array.isArray(row.translate)) C.grantItems(s, C.pairListToItems(row.translate), items);
              g.level = 0;
            }
            if (wantForge) {
              const group = cfg ? num(cfg.forgeGroup) : 0;
              const row = group ? gearForgeRow(group, star, stage) : null;
              const ratio = Math.max(0, Math.min(1, num(constRow.godGear_forge_reforge_return, 0.5)));
              if (row && Array.isArray(row.translate)) {
                const back = C.pairListToItems(row.translate).map(function (it) {
                  return { ItemId: it.ItemId, ItemNum: Math.max(0, Math.floor(it.ItemNum * ratio)) };
                }).filter(function (it) { return it.ItemNum > 0; });
                if (back.length) C.grantItems(s, back, items);
              }
              g.star = 0;
              g.stage = 0;
            }
            store.save();
          }
        }
        return [
          { name: "SCGearReforgeResp", obj: { Gear: g ? gear3Obj(g) : {}, Items: items } },
          { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
          { name: "SCGearStructListResp", obj: { GearList: api.gear3ListObj(s) } },
          api.itemListPush(s)
        ];
      },

      // ================= 本命法宝 =================
      CSFaBaoInfoReq: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCFaBaoInfoResp", obj: faBaoInfoObj(s) }];
      },

      CSFaBaoUpgradeReq: function (ctx, body) {
        const s = store.get();
        const f = C.fabaoState(s);
        const cur = faBaoRowById(f.cfgId) || faBaoRowByLevel(1);
        let upgraded = false;
        if (cur) {
          const next = cur.next_id ? faBaoRowById(cur.next_id) : null;
          const merged = {};
          C.pairListToItems(cur.cost || []).concat(C.pairListToItems(cur.stage_cost || [])).forEach(function (it) {
            if (it.ItemId > 0 && it.ItemNum > 0) merged[it.ItemId] = (merged[it.ItemId] || 0) + it.ItemNum;
          });
          const costs = Object.keys(merged).map(function (k) { return { ItemId: num(k), ItemNum: merged[k] }; });
          const affordable = costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); });
          if (next && costs.length && affordable) {
            costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
            f.cfgId = num(next.id);
            f.schedule = num(next.schedule, num(f.schedule, 0) + 1);
            upgraded = true;
          }
          if (upgraded) {
            api.evaluateTasks(s);
            store.save();
          }
        }
        return [
          { name: "SCFaBaoUpgradeResp", obj: { RoleId: s.player.roleId, FaBao: faBaoStruct(s), IsCritical: false } },
          { name: "SCFaBaoInfoResp", obj: faBaoInfoObj(s) },
          api.itemListPush(s)
        ];
      },

      CSFaBaoDiamondUpgradeReq: function (ctx, body) {
        const s = store.get();
        const f = C.fabaoState(s);
        const reqCfgId = num(body && body.CfgId) || 1;
        let row = gemRowById(reqCfgId);
        if (!row && reqCfgId > 0) {
          const byType = gemRowsByType(reqCfgId);
          row = byType.length ? byType[0] : null;
        }
        const fail = function () {
          return [
            {
              name: "SCFaBaoDiamondUpgradeResp",
              obj: { RoleId: s.player.roleId, DiamondCfgId: row ? num(row.id) : 0, CostDiamonds: {}, FaBaoDiamondList: diamondListObj(f) }
            },
            api.itemListPush(s)
          ];
        };
        if (!row) return fail();
        const cfgId = num(row.id);
        let d = f.diamonds.find(function (x) { return num(x.cfgId) === cfgId; });
        const next = nextGemRow(row);
        const costItems = C.pairListToItems(row.cost || []);
        const costMap = {};
        if (costItems.length) {
          // 1~7 级宝石：消耗配置材料合成下一级。
          if (!next || !costItems.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) return fail();
          costItems.forEach(function (it) {
            C.consumeItem(s, it.ItemId, it.ItemNum);
            costMap[String(it.ItemId)] = (costMap[String(it.ItemId)] || 0) + it.ItemNum;
          });
          if (!d) { d = { cfgId: num(next.id), exp: 0 }; f.diamonds.push(d); }
          else { d.cfgId = num(next.id); d.exp = 0; }
        } else if (num(row.groupid) > 0 && num(row.upgrade) > 0) {
          // 8 级以上宝石：消耗宝石材料累计升级进度。
          if (!d) { d = { cfgId: cfgId, exp: 0 }; f.diamonds.push(d); }
          const need = Math.max(0, num(row.upgrade) - num(d.exp));
          if (need <= 0 || !next) return fail();
          const preferred = body && body.CostDiamonds && typeof body.CostDiamonds === "object" ? body.CostDiamonds : null;
          const planned = planGemAdvance(s, need, preferred);
          if (!planned.ok) return fail();
          planned.plan.forEach(function (it) {
            C.consumeItem(s, it.ItemId, it.ItemNum);
            costMap[String(it.ItemId)] = (costMap[String(it.ItemId)] || 0) + it.ItemNum;
          });
          d.exp = Math.min(num(row.upgrade), num(d.exp) + planned.gain);
        } else {
          return fail();
        }
        store.save();
        return [{
          name: "SCFaBaoDiamondUpgradeResp",
          obj: { RoleId: s.player.roleId, DiamondCfgId: d ? num(d.cfgId) : cfgId, CostDiamonds: costMap, FaBaoDiamondList: diamondListObj(f) }
        }, api.itemListPush(s)];
      },

      CSFaBaoDiamondPromoteReq: function (ctx, body) {
        const s = store.get();
        const f = C.fabaoState(s);
        const type = num(body && body.DiamondType) || 1;
        const fail = function () {
          return [{ name: "SCFaBaoDiamondPromoteResp", obj: { Diamond: {} } }];
        };
        const d = f.diamonds.find(function (x) {
          if (num(x.cfgId) === type) return true;
          const gr = gemRowById(x.cfgId);
          return gr && num(gr.type) === type;
        });
        const currentRow = d ? gemRowById(d.cfgId) : (gemRowsByType(type)[0] || null);
        if (!d || !currentRow) return fail();
        const next = nextGemRow(currentRow);
        if (!next) return fail();
        const map = body && body.CostDiamonds && typeof body.CostDiamonds === "object" ? body.CostDiamonds : null;
        const mapKeys = map ? Object.keys(map).filter(function (k) { return num(map[k]) > 0; }) : [];
        let costs = [];
        if (mapKeys.length) {
          for (let i = 0; i < mapKeys.length; i++) {
            if (!C.hasItem(s, num(mapKeys[i]), num(map[mapKeys[i]]))) return fail();
          }
          costs = mapKeys.map(function (k) { return { ItemId: num(k), ItemNum: num(map[k]) }; });
        } else {
          costs = C.pairListToItems(currentRow.cost || []);
        }
        if (!costs.length || !costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) return fail();
        costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
        d.cfgId = num(next.id);
        d.exp = 0;
        store.save();
        return [
          { name: "SCFaBaoDiamondPromoteResp", obj: { Diamond: { CfgId: num(d.cfgId), Exp: num(d.exp) } } },
          api.itemListPush(s)
        ];
      },

      CSFaBaoSelectedDiamondReq: function (ctx, body) {
        const s = store.get();
        const f = C.fabaoState(s);
        f.selectedDiamonds = Array.isArray(body && body.CfgIds) ? body.CfgIds.map(num) : [];
        store.save();
        return [{ name: "SCFaBaoSelectedDiamondResp", obj: { RoleId: s.player.roleId, FaBaoDiamondList: diamondListObj(f) } }];
      },

      CSFaBaoUnSelectedDiamondReq: function (ctx, body) {
        const s = store.get();
        const f = C.fabaoState(s);
        const ids = Array.isArray(body && body.CfgIds) ? body.CfgIds.map(num) : [];
        f.selectedDiamonds = (f.selectedDiamonds || []).filter(function (id) { return ids.indexOf(num(id)) < 0; });
        store.save();
        return [{ name: "SCFaBaoUnSelectedDiamondResp", obj: { RoleId: s.player.roleId, FaBaoDiamondList: diamondListObj(f) } }];
      },

      CSFaBaoDiamondAutoComposeReq: function (ctx, body) {
        // 自动合成：仅当背包中对应宝石材料足够时按配置表逐阶合成，材料不足不赠送经验。
        const s = store.get();
        const f = C.fabaoState(s);
        const type = num(body && body.DiamondType);
        let changed = false;
        (f.diamonds || []).forEach(function (d) {
          let row = gemRowById(d.cfgId);
          if (!row) return;
          if (type > 0 && num(row.type) !== type) return;
          while (row) {
            const next = nextGemRow(row);
            const costs = C.pairListToItems(row.cost || []);
            if (!next || !costs.length || !costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) break;
            costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
            d.cfgId = num(next.id);
            d.exp = 0;
            changed = true;
            row = next;
          }
        });
        if (changed) store.save();
        return [
          { name: "SCFaBaoDiamondAutoComposeResp", obj: {} },
          { name: "SCFaBaoInfoResp", obj: faBaoInfoObj(s) },
          api.itemListPush(s)
        ];
      },

      CSFaBaoStartRefineSkinReq: function (ctx, body) {
        const s = store.get();
        const skinId = num(body && body.SkinId) || 1;
        const sk = skinState(s, skinId);
        const f = C.fabaoState(s);
        const nowMs = Date.now();
        const fail = function () { return [{ name: "SCFaBaoStartRefineSkinResp", obj: { SkinData: skinObj(sk) } }]; };
        if (isDefaultSkin(skinId) || sk.owned) return fail();
        if (num(sk.refineEndTS) > nowMs) return fail();
        const row = refineRowForSkin(skinId);
        if (!row) return fail();
        const unlockLv = num(row.unlock_mw_lvl, 0);
        if (unlockLv > 0 && num(f.cfgId) < unlockLv) return fail();
        const costs = C.pairListToItems(row.main_material || []).concat(C.pairListToItems(row.normal_material || []));
        if (!costs.length || !costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) return fail();
        costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
        const refineMs = Math.max(1, num(row.refine_time, 600)) * 1000;
        sk.refineEndTS = nowMs + refineMs;
        sk.refineTimes = num(sk.refineTimes) + 1;
        sk.successRate = num(row.success_rate, sk.successRate || 100);
        store.save();
        return [{ name: "SCFaBaoStartRefineSkinResp", obj: { SkinData: skinObj(sk) } }, api.itemListPush(s)];
      },

      CSFaBaoRefineSkinReq: function (ctx, body) {
        const s = store.get();
        const skinId = num(body && body.SkinId) || 1;
        const sk = skinState(s, skinId);
        const nowMs = Date.now();
        const endTs = num(sk.refineEndTS);
        let succeed = false;
        if (endTs > 0 && nowMs >= endTs) {
          const row = refineRowForSkin(skinId);
          const rate = row ? Math.max(0, Math.min(100, num(row.success_rate, 100))) : 0;
          succeed = rate > 0 && (rate >= 100 || Math.random() * 100 < rate);
          sk.refineEndTS = 0;
          if (succeed) {
            sk.owned = true;
            sk.refineSuccessCnt = num(sk.refineSuccessCnt) + 1;
          }
          store.save();
        }
        return [{
          name: "SCFaBaoRefineSkinResp",
          obj: {
            SkinData: [skinObj(sk)],
            IsSucceed: succeed,
            IsSucceedByChance: succeed,
            OldAttrs: {},
            NewAttrs: {}
          }
        }];
      },

      CSFaBaoSpeedRefineSkinReq: function (ctx, body) {
        const s = store.get();
        const skinId = num(body && body.SkinId) || 1;
        const sk = skinState(s, skinId);
        const nowMs = Date.now();
        const endTs = num(sk.refineEndTS);
        const fail = function () { return [{ name: "SCFaBaoSpeedRefineSkinResp", obj: { SkinData: skinObj(sk) } }]; };
        if (!(endTs > 0) || endTs <= nowMs || sk.owned) return fail();
        const costItems = Array.isArray(body && body.CostItems) ? body.CostItems.filter(function (it) {
          return it && num(it.Count !== undefined ? it.Count : it.ItemNum) > 0;
        }) : [];
        let paid = false;
        if (costItems.length) {
          const consumed = C.consumeCostList(s, costItems);
          paid = consumed.ok;
        } else {
          const need = Math.max(1, Math.ceil((endTs - nowMs) / 60000));
          if (C.hasItem(s, 2, need) && C.consumeItem(s, 2, need)) paid = true;
        }
        if (!paid) return fail();
        sk.refineEndTS = nowMs;
        store.save();
        return [{ name: "SCFaBaoSpeedRefineSkinResp", obj: { SkinData: skinObj(sk) } }, api.itemListPush(s)];
      },

      CSFaBaoCancelRefineSkinReq: function (ctx, body) {
        const s = store.get();
        const sk = skinState(s, num(body && body.SkinId) || 1);
        sk.refineEndTS = 0;
        store.save();
        return [{ name: "SCFaBaoCancelRefineSkinResp", obj: { SkinData: skinObj(sk) } }];
      },

      CSFaBaoChangeNameReq: function (ctx, body) {
        const s = store.get();
        const sk = skinState(s, num(body && body.SkinId) || 1);
        const nick = String((body && body.NickName) || "").trim();
        const constRows = C.table("constant_tbconstant");
        const constRow = (Array.isArray(constRows) ? constRows[0] : constRows) || {};
        const maxLen = Math.max(1, num(constRow.fabao_rename_length, 6));
        if (!nick || nick.length > maxLen) {
          return [{ name: "SCFaBaoChangeNameResp", obj: { SkinData: skinObj(sk), ErrCode: 1 } }];
        }
        const cnt = num(sk.nameChangeCnt);
        if (cnt > 0) {
          const renameCosts = C.pairListToItems(constRow.fabao_rename_cost || []);
          const affordable = renameCosts.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); });
          if (!affordable) {
            return [{ name: "SCFaBaoChangeNameResp", obj: { SkinData: skinObj(sk), ErrCode: 2 } }];
          }
          renameCosts.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
        }
        sk.nickName = nick;
        sk.nameChangeCnt = cnt + 1;
        store.save();
        return [{ name: "SCFaBaoChangeNameResp", obj: { SkinData: skinObj(sk), ErrCode: 0 } }];
      },

      CSFaBaoSwitchSkinReq: function (ctx, body) {
        const s = store.get();
        const f = C.fabaoState(s);
        const skinId = num(body && body.SkinId);
        if (skinId === 0 || isDefaultSkin(skinId) || skinState(s, skinId).owned) f.skinInUse = skinId;
        store.save();
        return [
          { name: "SCFabaoSwitchSkinResp", obj: { FaBao: faBaoStruct(s) } },
          { name: "SCFaBaoInfoResp", obj: faBaoInfoObj(s) }
        ];
      },

      // ================= 至宝 =================
      CSZhiBaoBaseInfoReq: function (ctx, body) {
        const s = store.get();
        // 根据背包中已有的至宝道具自动激活。
        const zlist = C.zhibaoState(s);
        zhibaoCfgRows().forEach(function (cfg) {
          const itemId = num(cfg.item_id) || num(cfg.auto_use_item);
          if (itemId > 0 && C.hasItem(s, itemId, 1)) ensureZhibao(s, cfg.id, true);
        });
        // 至宝面板首次打开至少给一件初始至宝（Lv0），避免整页空白。
        if (!zlist.length && zhibaoCfgRows().length) ensureZhibao(s, zhibaoCfgRows()[0].id, true);
        normalizeLottery(s);
        store.save();
        return [{
          name: "SCZhiBaoBaseInfoResp",
          obj: { RoleId: s.player.roleId, ZhiBaoList: zhibaoListObj(s), Lottery: lotteryObj(s) }
        }, api.itemListPush(s)];
      },

      CSZhiBaoUpgradeReq: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId) || 1;
        const z = ensureZhibao(s, cfgId, false);
        const fail = function () {
          return [
            { name: "SCZhiBaoUpgradeResp", obj: { RoleId: s.player.roleId, ZhiBao: z ? zhibaoObj(z) : {} } },
            { name: "SCZhiBaoBaseInfoResp", obj: { RoleId: s.player.roleId, ZhiBaoList: zhibaoListObj(s), Lottery: lotteryObj(s) } },
            api.itemListPush(s)
          ];
        };
        if (!z) return fail();
        const row = zhibaoLvRow(cfgId, num(z.lvl));
        const costs = row ? C.pairListToItems(row.lvup || []) : [];
        if (!row || !costs.length || !costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) return fail();
        costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
        z.lvl = num(z.lvl) + 1;
        const nextRow = zhibaoLvRow(cfgId, num(z.lvl));
        if (nextRow) z.energy = Math.min(num(nextRow.energy_cap, 200), Math.max(num(z.energy), num(nextRow.energy_cap, 200)));
        api.evaluateTasks(s);
        normalizeLottery(s);
        store.save();
        return [
          { name: "SCZhiBaoUpgradeResp", obj: { RoleId: s.player.roleId, ZhiBao: zhibaoObj(z) } },
          { name: "SCZhiBaoBaseInfoResp", obj: { RoleId: s.player.roleId, ZhiBaoList: zhibaoListObj(s), Lottery: lotteryObj(s) } },
          api.itemListPush(s)
        ];
      },

      CSZhiBaoUseReq: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId) || 1;
        const z = ensureZhibao(s, cfgId, false);
        const items = [];
        let drawResult = 0;
        let energyReturn = 0;
        const fail = function () {
          return [
            {
              name: "SCZhiBaoUseResp",
              obj: {
                RoleId: s.player.roleId,
                ZhiBao: z ? zhibaoObj(z) : {},
                BuildIdList: [],
                Items: [],
                EnergyReturn: 0,
                DrawResult: 0
              }
            },
            api.itemListPush(s)
          ];
        };
        if (!z) return fail();
        recoverZhibao(s, z);
        const row = zhibaoLvRow(cfgId, num(z.lvl)) || zhibaoLvRow(cfgId, 0) || {};
        const consume = Math.max(1, num(row.consume, 100));
        if (num(z.energy) < consume) return fail();
        z.energy = num(z.energy) - consume;
        const sticks = C.table("vip_tbzhibaostick");
        const giftId = num(body && body.GiftId);
        const divineRow = C.table("vip_tbzhibaodivine").find(function (r) {
          return num(r.id) === giftId || num(r.zhibao_id) === cfgId;
        });
        if (divineRow) {
          if (Array.isArray(divineRow.gift)) C.grantItems(s, C.pairListToItems(divineRow.gift), items);
          if (Array.isArray(divineRow.gifts) && divineRow.gifts.length >= 2) {
            C.grantItems(s, [{ ItemId: num(divineRow.gifts[0]), ItemNum: num(divineRow.gifts[1], 1) }], items);
          }
        }
        if (sticks.length) {
          const totalW = sticks.reduce(function (a, r) { return a + Math.max(0, num(r.weight, 1)); }, 0) || 1;
          let roll = Math.random() * totalW;
          let picked = sticks[sticks.length - 1];
          for (let i = 0; i < sticks.length; i++) {
            roll -= Math.max(0, num(sticks[i].weight, 1));
            if (roll <= 0) { picked = sticks[i]; drawResult = i; break; }
          }
          if (picked && Array.isArray(picked.reward)) C.grantItems(s, C.pairListToItems(picked.reward), items);
        }
        api.evaluateTasks(s);
        normalizeLottery(s);
        store.save();
        return [
          {
            name: "SCZhiBaoUseResp",
            obj: {
              RoleId: s.player.roleId,
              ZhiBao: zhibaoObj(z),
              BuildIdList: [],
              Items: items,
              EnergyReturn: energyReturn,
              DrawResult: drawResult
            }
          },
          api.itemListPush(s)
        ];
      },

      CSZhiBaoChargeEnergyReq: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId) || 1;
        const z = ensureZhibao(s, cfgId, false);
        const fail = function () {
          return [
            { name: "SCZhiBaoEnergyUpdateResp", obj: { RoleId: s.player.roleId, ZhiBaoList: zhibaoListObj(s) } },
            { name: "SCZhiBaoBaseInfoResp", obj: { RoleId: s.player.roleId, ZhiBaoList: zhibaoListObj(s), Lottery: lotteryObj(s) } }
          ];
        };
        if (!z) return fail();
        recoverZhibao(s, z);
        const row = zhibaoLvRow(cfgId, num(z.lvl)) || zhibaoLvRow(cfgId, 0) || {};
        const cap = Math.max(1, num(row.energy_cap, 200));
        if (num(z.energy) >= cap) return fail();
        const constRows = C.table("constant_tbconstant");
        const constRow = Array.isArray(constRows) ? (constRows[0] || {}) : (constRows || {});
        const day = C.dayKey();
        if (z.chargeDay !== day) { z.chargeDay = day; z.chargeDayCnt = 0; }
        const times = num(constRow.zhibao_chargerd_times, 1);
        if (times > 0 && num(z.chargeDayCnt) >= times) return fail();
        const deplete = C.pairListToItems(constRow.zhibao_chargerd_deplete || []);
        if (!deplete.length || !deplete.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) return fail();
        deplete.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
        const recover = Math.max(1, num(constRow.zhibao_chargerd_recover, 100));
        z.energy = Math.min(cap, num(z.energy) + recover);
        z.lastChargeEnergyTime = Date.now();
        z.chargeEnergyCnt = num(z.chargeEnergyCnt) + 1;
        z.chargeDayCnt = num(z.chargeDayCnt) + 1;
        normalizeLottery(s);
        store.save();
        return [
          { name: "SCZhiBaoEnergyUpdateResp", obj: { RoleId: s.player.roleId, ZhiBaoList: zhibaoListObj(s) } },
          { name: "SCZhiBaoBaseInfoResp", obj: { RoleId: s.player.roleId, ZhiBaoList: zhibaoListObj(s), Lottery: lotteryObj(s) } },
          api.itemListPush(s)
        ];
      },

      CSZhiBaoLotteryReq: function (ctx, body) {
        const s = store.get();
        const isMulti = !!(body && body.IsMulti);
        // 客户端 ZhiBaoDrawView：单抽 LOTTERY_COUNT_1=1、连抽 LOTTERY_COUNT_5=5。
        const cnt = isMulti ? 5 : 1;
        const info = normalizeLottery(s);
        const row = info.row;
        const fail = function () {
          // 失败响应也需落盘归一化结果（旧档 cfgId=0 或当前档位至宝已拥有时的切档）。
          const lot = lotteryObj(s);
          store.save();
          return [{
            name: "SCZhiBaoLotteryResp",
            obj: { RoleId: s.player.roleId, Lottery: lot, Items: [] }
          }];
        };
        if (!row) return fail();
        const freeUsed = Math.min(cnt, zhibaoFreeDrawCnt(s, row));
        const paid = cnt - freeUsed;
        const costs = C.pairListToItems(row.cost || []);
        if (paid > 0 && (!costs.length || !costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum * paid); }))) {
          return fail();
        }
        if (paid > 0) costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum * paid); });
        info.state.freeCnt = Math.max(0, Math.floor(num(info.state.freeCnt))) + freeUsed;

        // 概率模型与客户端 ZhiBaoProbabilityPop 一致：
        // 先按 probably/10000 判定本命至宝激活道具（row.item_id）；
        // 未命中则按 gifts 三元组 [itemId, count, weight] 的权重抽取。
        const rawGifts = Array.isArray(row.gifts) ? row.gifts : [];
        const outcomes = [];
        let totalWeight = 0;
        for (let gi = 0; gi + 2 < rawGifts.length; gi += 3) {
          const o = {
            ItemId: num(rawGifts[gi]),
            ItemNum: Math.max(1, num(rawGifts[gi + 1], 1)),
            weight: Math.max(0, num(rawGifts[gi + 2]))
          };
          if (o.ItemId > 0 && o.weight > 0) { outcomes.push(o); totalWeight += o.weight; }
        }
        const rareProb = Math.max(0, Math.min(1, num(row.probably) / 10000));
        const giftPairs = C.pairListToItems(row.gift || []);
        const zSet = C.zhibaoState(s);
        const items = [];
        const added = [];
        for (let i = 0; i < cnt; i++) {
          if (giftPairs.length) C.grantItems(s, giftPairs, items);
          let pick = null;
          if (Math.random() < rareProb && num(row.item_id) > 0) {
            pick = { ItemId: num(row.item_id), ItemNum: 1, rare: true };
          } else if (outcomes.length && totalWeight > 0) {
            let roll = Math.random() * totalWeight;
            let chosen = outcomes[outcomes.length - 1];
            for (let oi = 0; oi < outcomes.length; oi++) {
              roll -= outcomes[oi].weight;
              if (roll < 0) { chosen = outcomes[oi]; break; }
            }
            pick = { ItemId: chosen.ItemId, ItemNum: chosen.ItemNum, rare: false };
          }
          if (pick && pick.ItemId > 0) {
            C.grantItems(s, [{ ItemId: pick.ItemId, ItemNum: pick.ItemNum }], items);
            if (pick.rare) {
              const zid = num(row.zhibao_id) || 1;
              if (!zSet.some(function (x) { return num(x.cfgId) === zid; })) {
                const z = ensureZhibao(s, zid, true);
                if (z) added.push(z);
              }
            }
          }
        }
        api.evaluateTasks(s);
        // 先完成至宝获取后的档位推进/规范化，再落盘并构建响应，确保磁盘与回包一致。
        normalizeLottery(s);
        const zhibaoList = zhibaoListObj(s);
        const finalLottery = lotteryObj(s);
        store.save();
        const out = [
          { name: "SCZhiBaoLotteryResp", obj: { RoleId: s.player.roleId, Lottery: finalLottery, Items: items } },
          { name: "SCZhiBaoBaseInfoResp", obj: { RoleId: s.player.roleId, ZhiBaoList: zhibaoList, Lottery: finalLottery } },
          api.itemListPush(s)
        ];
        added.forEach(function (z) {
          out.push({ name: "SCZhiBaoAddResp", obj: { RoleId: s.player.roleId, ZhiBao: zhibaoObj(z) } });
        });
        return out;
      },

      CSShowZhiBaoReq: function (ctx, body) {
        const s = store.get();
        s.showZhiBao = !!(body && body.isShow);
        store.save();
        return [{ name: "SCShowZhiBaoResp", obj: {} }];
      }
    },
    responseNames: {
      CSZhiBaoChargeEnergyReq: "SCZhiBaoEnergyUpdateResp"
    },
    infoObj: faBaoInfoObj,
    zhibaoBaseInfoObj: function (s) {
      return { RoleId: num(s.player.roleId), ZhiBaoList: zhibaoListObj(s), Lottery: lotteryObj(s) };
    }
  };
};
