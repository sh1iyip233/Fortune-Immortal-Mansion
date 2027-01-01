"use strict";
/* 皮肤与皮肤博物馆系统：show_tbshowresource / show_tbshowskin / chattemplate_tbchatemoji / badge_hall_* */

module.exports = function createSkinHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  const STATUS_NONE = 0;
  const STATUS_ACTIVED = 1;
  const STATUS_SELECTED = 2;
  const STATUS_EXPIRED = 3;

  function showResourceRows() { return C.table("show_tbshowresource"); }
  function showResourceById(cfgId) {
    const id = num(cfgId);
    return showResourceRows().find(function (r) { return num(r.id) === id; }) || null;
  }
  function fairySkinRows() { return C.table("show_tbshowskin"); }
  function fairySkinById(cfgId) {
    const id = num(cfgId);
    return fairySkinRows().find(function (r) { return num(r.id) === id; }) || null;
  }
  function emojiRows() { return C.table("chattemplate_tbchatemoji"); }
  function emojiById(cfgId) {
    const id = num(cfgId);
    return emojiRows().find(function (r) { return num(r.id) === id; }) || null;
  }
  function badgeRewardRows() { return C.table("badge_hall_tbbadgehalllevelreward"); }
  function badgeTierRows() { return C.table("badge_hall_tbbadgehalltier"); }

  function skinState(s) {
    if (!s.skinData || typeof s.skinData !== "object") s.skinData = {};
    const d = s.skinData;
    if (!d.owned || typeof d.owned !== "object") d.owned = {};
    if (!Array.isArray(d.effectSkinIds)) d.effectSkinIds = [];
    if (!d.likes || typeof d.likes !== "object") d.likes = {};
    if (!d.museum || typeof d.museum !== "object") d.museum = {};
    if (!Array.isArray(d.museum.claimed)) d.museum.claimed = [];
    if (!Number.isFinite(Number(d.museum.hideStatus))) d.museum.hideStatus = 0;
    if (!Number.isFinite(Number(d.museum.score))) d.museum.score = 0;
    if (!Number.isFinite(Number(d.museum.level))) d.museum.level = 1;
    if (!Array.isArray(d.fairySkinIds)) d.fairySkinIds = [];
    if (!Array.isArray(d.emojiIds)) d.emojiIds = [];
    return d;
  }

  function isRecordExpired(rec) {
    if (!rec) return true;
    const exp = num(rec.expireTime, -1);
    return exp > 0 && Date.now() >= exp;
  }

  function isRecordActive(rec) {
    if (!rec) return false;
    const st = num(rec.status, STATUS_NONE);
    if (st !== STATUS_ACTIVED && st !== STATUS_SELECTED) return false;
    return !isRecordExpired(rec);
  }

  function toSkinStruct(cfgId, rec) {
    return {
      CfgId: num(cfgId),
      Status: num(rec && rec.status, STATUS_ACTIVED),
      ExpireTime: num(rec && rec.expireTime, -1)
    };
  }

  function ensureDefaults(s) {
    const state = skinState(s);
    let changed = false;
    const rows = showResourceRows();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || !row.default) continue;
      const key = String(num(row.id));
      if (!state.owned[key]) {
        state.owned[key] = {
          status: row.default_wear ? STATUS_SELECTED : STATUS_ACTIVED,
          expireTime: -1
        };
        changed = true;
      }
    }
    return changed;
  }

  function normalizeExpired(s) {
    const state = skinState(s);
    let changed = false;
    Object.keys(state.owned).forEach(function (k) {
      const rec = state.owned[k];
      if (!rec) { delete state.owned[k]; changed = true; return; }
      if (isRecordExpired(rec) && num(rec.status) !== STATUS_EXPIRED) {
        rec.status = STATUS_EXPIRED;
        changed = true;
      }
    });
    return changed;
  }

  function skinInfoObj(s) {
    const state = skinState(s);
    ensureDefaults(s);
    normalizeExpired(s);
    const list = [];
    Object.keys(state.owned).forEach(function (k) {
      const rec = state.owned[k];
      if (!rec) return;
      const cfgId = num(k);
      if (!(cfgId > 0)) return;
      if (!showResourceById(cfgId)) return;
      list.push(toSkinStruct(cfgId, rec));
    });
    list.sort(function (a, b) { return a.CfgId - b.CfgId; });
    const effectIds = state.effectSkinIds.map(num).filter(function (id) {
      const rec = state.owned[String(id)];
      return id > 0 && isRecordActive(rec);
    });
    state.effectSkinIds = effectIds;
    return {
      RoleId: num(s.player.roleId),
      SkinStructList: list,
      EffectSkinIds: effectIds
    };
  }

  function tryActivateSkin(s, cfgId) {
    const row = showResourceById(cfgId);
    if (!row) return { ok: false, delta: {}, consumedItemId: 0 };
    const state = skinState(s);
    ensureDefaults(s);
    normalizeExpired(s);
    const key = String(num(cfgId));
    const cur = state.owned[key];
    if (isRecordActive(cur)) {
      return { ok: true, already: true, delta: toSkinStruct(cfgId, cur), consumedItemId: 0 };
    }
    if (row.default) {
      state.owned[key] = {
        status: row.default_wear ? STATUS_SELECTED : STATUS_ACTIVED,
        expireTime: -1
      };
      store.save();
      return { ok: true, delta: toSkinStruct(cfgId, state.owned[key]), consumedItemId: 0 };
    }
    const itemIds = Array.isArray(row.itemid) ? row.itemid.map(num).filter(function (n) { return n > 0; }) : [];
    let chosenItem = 0;
    for (let i = 0; i < itemIds.length; i++) {
      if (C.hasItem(s, itemIds[i], 1) && C.consumeItem(s, itemIds[i], 1)) {
        chosenItem = itemIds[i];
        break;
      }
    }
    if (!chosenItem) return { ok: false, delta: {}, consumedItemId: 0 };
    let expireTime = -1;
    const itemCfg = C.itemCfg ? C.itemCfg(chosenItem) : null;
    if (itemCfg && Array.isArray(itemCfg.auto_id) && itemCfg.auto_id.length) {
      let pair = itemCfg.auto_id[0];
      for (let j = 0; j < itemCfg.auto_id.length; j++) {
        if (Array.isArray(itemCfg.auto_id[j]) && num(itemCfg.auto_id[j][0]) === num(cfgId)) {
          pair = itemCfg.auto_id[j];
          break;
        }
      }
      if (Array.isArray(pair)) {
        const days = num(pair[1], -1);
        if (days > 0) expireTime = Date.now() + days * 24 * 3600 * 1000;
      }
    }
    state.owned[key] = { status: STATUS_ACTIVED, expireTime: expireTime };
    store.save();
    return {
      ok: true,
      delta: toSkinStruct(cfgId, state.owned[key]),
      consumedItemId: chosenItem
    };
  }

  function computeMuseumLevel(score) {
    const rows = badgeRewardRows();
    let level = 1;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (num(row.need_score, 0) <= score && num(row.id, 0) > level) {
        level = num(row.id);
      }
    }
    return level;
  }

  function computeMuseumAttrs(level) {
    const attrs = {};
    const tiers = badgeTierRows();
    for (let i = 0; i < tiers.length; i++) {
      const row = tiers[i];
      if (num(row.unlock_level, 0) > level) continue;
      const list = Array.isArray(row.attr) ? row.attr : [];
      for (let j = 0; j < list.length; j++) {
        const pair = list[j];
        if (!Array.isArray(pair)) continue;
        const aid = num(pair[0]);
        const val = num(pair[1]);
        if (aid > 0 && val) attrs[aid] = num(attrs[aid]) + val;
      }
    }
    return attrs;
  }

  function museumInfoObj(s) {
    const state = skinState(s);
    ensureDefaults(s);
    normalizeExpired(s);
    let score = 0;
    const skinIds = [];
    const fairySkinIds = [];
    const emojiIds = [];

    // 1) Player appearance skins (show_tbshowresource)
    Object.keys(state.owned).forEach(function (k) {
      const rec = state.owned[k];
      if (!isRecordActive(rec)) return;
      const id = num(k);
      const row = showResourceById(id);
      if (!row) return;
      skinIds.push(id);
      if (row.show_badgehall) score += Math.max(0, num(row.series_score, 0));
    });

    // 2) Fairy skins (show_tbshowskin) from owned fairies + persisted list
    const fairySet = {};
    state.fairySkinIds.forEach(function (id) { if (num(id) > 0) fairySet[String(num(id))] = true; });
    (s.fairies || []).forEach(function (f) {
      (Array.isArray(f && f.skinIds) ? f.skinIds : []).forEach(function (id) {
        if (num(id) > 0) fairySet[String(num(id))] = true;
      });
    });
    Object.keys(fairySet).forEach(function (k) {
      const id = num(k);
      const row = fairySkinById(id);
      if (!row) return;
      fairySkinIds.push(id);
      if (row.show_badgehall) score += Math.max(0, num(row.series_score, 0));
    });

    // 3) Chat emojis (chattemplate_tbchatemoji): persisted ids + items owned
    const emojiSet = {};
    state.emojiIds.forEach(function (id) { if (num(id) > 0) emojiSet[String(num(id))] = true; });
    emojiRows().forEach(function (row) {
      const itemId = num(row.item);
      if (itemId > 0 && C.hasItem(s, itemId, 1)) emojiSet[String(num(row.id))] = true;
    });
    Object.keys(emojiSet).forEach(function (k) {
      const id = num(k);
      const row = emojiById(id);
      if (!row) return;
      emojiIds.push(id);
      if (row.show_badgehall) score += Math.max(0, num(row.series_score, 0));
    });

    skinIds.sort(function (a, b) { return a - b; });
    fairySkinIds.sort(function (a, b) { return a - b; });
    emojiIds.sort(function (a, b) { return a - b; });

    const level = computeMuseumLevel(score);
    const attrs = computeMuseumAttrs(level);
    state.museum.score = score;
    state.museum.level = level;
    state.museum.claimed = state.museum.claimed.map(num).filter(function (n) { return n > 0; });
    state.museum.claimed.sort(function (a, b) { return a - b; });
    return {
      RoleId: num(s.player.roleId),
      Score: score,
      Level: level,
      Attrs: attrs,
      ClaimedRewardLevels: state.museum.claimed.slice(),
      SkinIds: skinIds,
      FairySkinIds: fairySkinIds,
      EmojiIds: emojiIds
    };
  }

  function hideStatusObj(s) {
    const state = skinState(s);
    return { HideStatus: num(state.museum.hideStatus, 0) };
  }

  return {
    skinState: skinState,
    skinInfoObj: skinInfoObj,
    museumInfoObj: museumInfoObj,
    hideStatusObj: hideStatusObj,
    handlers: {
      CSSkinInfoReq: function (ctx, body) {
        const s = store.get();
        ensureDefaults(s);
        normalizeExpired(s);
        store.save();
        return [{ name: "SCSkinInfoResp", obj: skinInfoObj(s) }];
      },

      CSSkinActiveReq: function (ctx, body) {
        const s = store.get();
        const targetRole = num(body && body.RoleId) || num(s.player.roleId);
        const cfgId = num(body && body.CfgId);
        const fail = function () {
          return [{ name: "SCSkinActiveResp", obj: { RoleId: num(s.player.roleId), Delta: {} } }];
        };
        if (targetRole !== num(s.player.roleId) || !(cfgId > 0)) return fail();
        const res = tryActivateSkin(s, cfgId);
        if (!res.ok) return fail();
        const out = [{
          name: "SCSkinActiveResp",
          obj: { RoleId: num(s.player.roleId), Delta: res.delta }
        }];
        if (res.consumedItemId) out.push(api.itemListPush(s));
        out.push({
          name: "SCSkinUpdateResp",
          obj: {
            RoleId: num(s.player.roleId),
            DeltaList: [res.delta],
            EffectSkinIds: skinState(s).effectSkinIds.slice()
          }
        });
        return out;
      },

      CSSkinSelectReq: function (ctx, body) {
        const s = store.get();
        const targetRole = num(body && body.RoleId) || num(s.player.roleId);
        const cfgId = num(body && body.CfgId);
        const fail = function () {
          return [{ name: "SCSkinSelectResp", obj: { RoleId: num(s.player.roleId), DeltaList: [] } }];
        };
        if (targetRole !== num(s.player.roleId) || !(cfgId > 0)) return fail();
        const row = showResourceById(cfgId);
        if (!row) return fail();
        const state = skinState(s);
        ensureDefaults(s);
        normalizeExpired(s);
        const rec = state.owned[String(cfgId)];
        if (!isRecordActive(rec)) return fail();
        const type = num(row.type, 0);
        const deltas = [];
        const deltaMap = {};
        Object.keys(state.owned).forEach(function (k) {
          const otherId = num(k);
          if (otherId === cfgId) return;
          const other = state.owned[k];
          if (!other || num(other.status) !== STATUS_SELECTED) return;
          const otherRow = showResourceById(otherId);
          if (!otherRow) return;
          if (type > 0 && num(otherRow.type, 0) !== type) return;
          other.status = STATUS_ACTIVED;
          const delta = toSkinStruct(otherId, other);
          deltas.push(delta);
          deltaMap[String(otherId)] = delta;
        });
        rec.status = STATUS_SELECTED;
        const selfDelta = toSkinStruct(cfgId, rec);
        if (!deltaMap[String(cfgId)]) deltas.push(selfDelta);
        else deltaMap[String(cfgId)] = selfDelta;
        store.save();
        return [
          { name: "SCSkinSelectResp", obj: { RoleId: num(s.player.roleId), DeltaList: deltas } },
          {
            name: "SCSkinUpdateResp",
            obj: { RoleId: num(s.player.roleId), DeltaList: deltas, EffectSkinIds: state.effectSkinIds.slice() }
          }
        ];
      },

      CSSkinUnSelectReq: function (ctx, body) {
        const s = store.get();
        const targetRole = num(body && body.RoleId) || num(s.player.roleId);
        const cfgId = num(body && body.CfgId);
        const fail = function () {
          return [{ name: "SCSkinUnSelectResp", obj: { RoleId: num(s.player.roleId), DeltaList: [] } }];
        };
        if (targetRole !== num(s.player.roleId) || !(cfgId > 0)) return fail();
        const state = skinState(s);
        ensureDefaults(s);
        normalizeExpired(s);
        const rec = state.owned[String(cfgId)];
        if (!rec || num(rec.status) !== STATUS_SELECTED) return fail();
        rec.status = STATUS_ACTIVED;
        const delta = toSkinStruct(cfgId, rec);
        store.save();
        return [
          { name: "SCSkinUnSelectResp", obj: { RoleId: num(s.player.roleId), DeltaList: [delta] } },
          {
            name: "SCSkinUpdateResp",
            obj: { RoleId: num(s.player.roleId), DeltaList: [delta], EffectSkinIds: state.effectSkinIds.slice() }
          }
        ];
      },

      CSSkinEffectSelectReq: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId);
        const state = skinState(s);
        ensureDefaults(s);
        normalizeExpired(s);
        const row = cfgId > 0 ? showResourceById(cfgId) : null;
        const rec = state.owned[String(cfgId)];
        const hasDressAttr = !!(row && Array.isArray(row.effect_wear) && row.effect_wear.length > 0);
        if (!hasDressAttr || !isRecordActive(rec)) {
          return [{ name: "SCSkinEffectSelectResp", obj: { EffectSkinIds: state.effectSkinIds.slice() } }];
        }
        const idx = state.effectSkinIds.indexOf(cfgId);
        if (idx >= 0) state.effectSkinIds.splice(idx, 1);
        else state.effectSkinIds.push(cfgId);
        store.save();
        return [
          { name: "SCSkinEffectSelectResp", obj: { EffectSkinIds: state.effectSkinIds.slice() } },
          {
            name: "SCSkinUpdateResp",
            obj: { RoleId: num(s.player.roleId), DeltaList: [], EffectSkinIds: state.effectSkinIds.slice() }
          }
        ];
      },

      CSSkinLikeInfoReq: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId);
        const state = skinState(s);
        const valid = !!(showResourceById(cfgId) || fairySkinById(cfgId));
        const rec = valid ? (state.likes[String(cfgId)] || null) : null;
        return [{
          name: "SCSkinLikeInfoResp",
          obj: {
            Info: {
              CfgId: cfgId,
              LikeCount: valid && rec ? Math.max(0, num(rec.count, 0)) : 0,
              IsLiked: !!(valid && rec && rec.liked)
            }
          }
        }];
      },

      CSSkinLikeReq: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId);
        const state = skinState(s);
        const valid = !!(showResourceById(cfgId) || fairySkinById(cfgId));
        if (!valid) {
          return [{
            name: "SCSkinLikeResp",
            obj: { Info: { CfgId: cfgId, LikeCount: 0, IsLiked: false } }
          }];
        }
        const key = String(cfgId);
        if (!state.likes[key]) state.likes[key] = { count: 0, liked: false };
        const rec = state.likes[key];
        if (!rec.liked) {
          rec.liked = true;
          rec.count = Math.max(0, num(rec.count, 0)) + 1;
          store.save();
        }
        return [{
          name: "SCSkinLikeResp",
          obj: {
            Info: {
              CfgId: cfgId,
              LikeCount: Math.max(0, num(rec.count, 0)),
              IsLiked: true
            }
          }
        }];
      },

      CSSkinMuseumInfoReq: function (ctx, body) {
        const s = store.get();
        const target = num(body && body.RoleId) || num(s.player.roleId);
        if (target !== num(s.player.roleId)) {
          return [{ name: "SCSkinMuseumInfoResp", obj: { Info: { RoleId: target } } }];
        }
        const info = museumInfoObj(s);
        store.save();
        return [{ name: "SCSkinMuseumInfoResp", obj: { Info: info } }];
      },

      CSSkinMuseumLevelRewardClaimReq: function (ctx, body) {
        const s = store.get();
        const level = num(body && body.Level);
        const state = skinState(s);
        const info = museumInfoObj(s);
        const row = badgeRewardRows().find(function (r) { return num(r.id) === level; }) || null;
        const rewardItems = row ? C.pairListToItems(row.reward || []) : [];
        const fail = function () {
          return [{
            name: "SCSkinMuseumLevelRewardClaimResp",
            obj: {
              Level: level,
              Rewards: [],
              ClaimedRewardLevels: state.museum.claimed.slice()
            }
          }];
        };
        if (!(level > 0) || !row || !rewardItems.length) return fail();
        if (info.Level < level || num(info.Score) < num(row.need_score, 0)) return fail();
        if (state.museum.claimed.indexOf(level) >= 0) return fail();
        const granted = C.grantItems(s, rewardItems);
        state.museum.claimed.push(level);
        state.museum.claimed.sort(function (a, b) { return a - b; });
        api.evaluateTasks(s);
        store.save();
        const out = [{
          name: "SCSkinMuseumLevelRewardClaimResp",
          obj: {
            Level: level,
            Rewards: granted,
            ClaimedRewardLevels: state.museum.claimed.slice()
          }
        }];
        out.push(api.itemListPush(s));
        return out;
      },

      CSSkinMuseumHideStatusSetReq: function (ctx, body) {
        const s = store.get();
        const state = skinState(s);
        const hs = num(body && body.HideStatus, -1);
        if (hs === 0 || hs === 1) {
          state.museum.hideStatus = hs;
          store.save();
        }
        return [{ name: "SCSkinMuseumHideStatusSetResp", obj: { HideStatus: num(state.museum.hideStatus, 0) } }];
      },

      CSSkinMuseumHideStatusQueryReq: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCSkinMuseumHideStatusQueryResp", obj: hideStatusObj(s) }];
      }
    },
    responseNames: {
      CSSkinInfoReq: "SCSkinInfoResp",
      CSSkinActiveReq: "SCSkinActiveResp",
      CSSkinSelectReq: "SCSkinSelectResp",
      CSSkinUnSelectReq: "SCSkinUnSelectResp",
      CSSkinEffectSelectReq: "SCSkinEffectSelectResp",
      CSSkinLikeInfoReq: "SCSkinLikeInfoResp",
      CSSkinLikeReq: "SCSkinLikeResp",
      CSSkinMuseumInfoReq: "SCSkinMuseumInfoResp",
      CSSkinMuseumLevelRewardClaimReq: "SCSkinMuseumLevelRewardClaimResp",
      CSSkinMuseumHideStatusSetReq: "SCSkinMuseumHideStatusSetResp",
      CSSkinMuseumHideStatusQueryReq: "SCSkinMuseumHideStatusQueryResp"
    }
  };
};
