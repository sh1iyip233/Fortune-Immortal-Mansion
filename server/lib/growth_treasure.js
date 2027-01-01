"use strict";
/* 古宝与古宝图鉴系统：treasure_tbtreasure / treasure_tbtreasurestar / treasure_tbtreasurebook */

module.exports = function createTreasureHandlers(api, C) {
  const store = C.store;
  const num = C.num;
  const UNIVERSAL_DEBRIS_ID = 800000;

  function treasureRows() { return C.table("treasure_tbtreasure"); }
  function treasureRowById(id) {
    const tid = num(id);
    return treasureRows().find(function (r) { return num(r.id) === tid; }) || null;
  }
  function treasureStarRows() { return C.table("treasure_tbtreasurestar"); }
  function treasureStarRow(groupId, lvl) {
    return treasureStarRows().find(function (r) {
      return num(r.group_id) === num(groupId) && num(r.lvl) === num(lvl);
    }) || null;
  }
  function treasureStarCost(row, star) {
    if (!row) return 0;
    const starRow = treasureStarRow(row.star_group, star);
    return starRow ? Math.max(0, num(starRow.cost, 0)) : 0;
  }
  function treasureBookRows() { return C.table("treasure_tbtreasurebook"); }
  function bookRow(bookId, lv) {
    return treasureBookRows().find(function (r) {
      return num(r.book_id) === num(bookId) && num(r.book_lv) === num(lv);
    }) || null;
  }
  function allBookIds() {
    const seen = {};
    const out = [];
    treasureBookRows().forEach(function (r) {
      const id = num(r.book_id);
      if (id > 0 && !seen[String(id)]) { seen[String(id)] = true; out.push(id); }
    });
    return out;
  }

  function treasureState(s) {
    if (!s.treasureData || typeof s.treasureData !== "object") s.treasureData = {};
    const t = s.treasureData;
    if (!t.list || typeof t.list !== "object") t.list = {};
    if (!t.books || typeof t.books !== "object") t.books = {};
    return t;
  }

  function treasureCp(row, star) {
    if (!row) return 0;
    const starRow = treasureStarRow(row.star_group, star);
    if (!starRow || !Array.isArray(starRow.attr)) return 0;
    let total = 0;
    starRow.attr.forEach(function (pair) {
      if (Array.isArray(pair)) total += Math.abs(num(pair[1], 0));
    });
    return total;
  }

  function treasureStructObj(rec, row) {
    if (!rec) return {};
    const r = row || treasureRowById(rec.id);
    const star = Math.max(0, num(rec.star, 0));
    return {
      TreasureId: num(rec.id),
      Star: star,
      Cp: treasureCp(r, star)
    };
  }

  function treasureListObj(s) {
    const st = treasureState(s);
    const list = [];
    Object.keys(st.list).forEach(function (k) {
      const rec = st.list[k];
      if (!rec) return;
      const row = treasureRowById(rec.id);
      if (!row) return;
      list.push(treasureStructObj(rec, row));
    });
    list.sort(function (a, b) { return a.TreasureId - b.TreasureId; });
    const books = {};
    Object.keys(st.books).forEach(function (k) {
      const lv = num(st.books[k], 0);
      if (lv > 0) books[String(num(k))] = lv;
    });
    return {
      RoleId: num(s.player.roleId),
      TreasureList: list,
      TreasureBook: books
    };
  }

  function bookTreasuresMet(s, row) {
    if (!row) return false;
    const ids = Array.isArray(row.treasure) ? row.treasure.map(num).filter(function (n) { return n > 0; }) : [];
    if (!ids.length) return false;
    const need = Math.max(0, num(row.num_min, 0));
    const st = treasureState(s);
    return ids.every(function (tid) {
      const rec = st.list[String(tid)];
      return !!(rec && num(rec.star, 0) >= need);
    });
  }

  function tryInitTreasure(s, treasureId) {
    const id = num(treasureId);
    const row = treasureRowById(id);
    if (!row) return null;
    const st = treasureState(s);
    if (st.list[String(id)]) return null;
    const debris = num(row.debris);
    const need = Math.max(1, num(row.debris_num, 1));
    if (!(debris > 0) || !C.hasItem(s, debris, need)) return null;
    if (!C.consumeItem(s, debris, need)) return null;
    const star = Math.max(1, num(row.init_star, 1));
    st.list[String(id)] = { id: id, star: star };
    return { Id: id, OldStarLv: 0, NewStarLv: star };
  }

  function tryUpgradeTreasure(s, treasureId) {
    const id = num(treasureId);
    const row = treasureRowById(id);
    if (!row) return null;
    const st = treasureState(s);
    const rec = st.list[String(id)];
    if (!rec) return null;
    if (row.is_lvup === false || num(row.is_lvup, 1) === 0) return null;
    const oldStar = Math.max(1, num(rec.star, 1));
    const maxStar = Math.max(0, num(row.lv_max, 0));
    if (maxStar > 0 && oldStar >= maxStar) return null;
    const cost = treasureStarCost(row, oldStar);
    const debris = num(row.debris);
    if (!(cost > 0) || !(debris > 0)) return null;
    if (!C.hasItem(s, debris, cost)) return null;
    if (!C.consumeItem(s, debris, cost)) return null;
    rec.star = oldStar + 1;
    return { Id: id, OldStarLv: oldStar, NewStarLv: rec.star };
  }

  function tryInitBook(s, bookId) {
    const bid = num(bookId);
    if (!(bid > 0)) return null;
    const st = treasureState(s);
    if (num(st.books[String(bid)], 0) > 0) return null;
    const row = bookRow(bid, 1);
    if (!row || !bookTreasuresMet(s, row)) return null;
    st.books[String(bid)] = 1;
    return { BookId: bid, OldBookLv: 0, NewBookLv: 1 };
  }

  function tryLvUpBook(s, bookId) {
    const bid = num(bookId);
    if (!(bid > 0)) return null;
    const st = treasureState(s);
    const curLv = num(st.books[String(bid)], 0);
    if (curLv <= 0) return null;
    const row = bookRow(bid, curLv + 1);
    if (!row || !bookTreasuresMet(s, row)) return null;
    st.books[String(bid)] = curLv + 1;
    return { BookId: bid, OldBookLv: curLv, NewBookLv: curLv + 1 };
  }

  return {
    treasureState: treasureState,
    treasureListObj: treasureListObj,
    handlers: {
      CSTreasureInitReq: function (ctx, body) {
        const s = store.get();
        const tid = num(body && body.TreasureId);
        const change = tryInitTreasure(s, tid);
        if (!change) {
          return [
            { name: "SCTreasureInitResp", obj: { Change: {} } },
            { name: "SCTreasureListResp", obj: treasureListObj(s) }
          ];
        }
        api.evaluateTasks(s);
        store.save();
        return [
          { name: "SCTreasureInitResp", obj: { Change: change } },
          { name: "SCTreasureDeltaResp", obj: { RoleId: num(s.player.roleId), Deltas: [treasureStructObj(treasureState(s).list[String(tid)])] } },
          { name: "SCTreasureListResp", obj: treasureListObj(s) },
          api.itemListPush(s)
        ];
      },

      CSTreasureUpgrade: function (ctx, body) {
        const s = store.get();
        const tid = num(body && body.TreasureId);
        const curStarLvl = num(body && body.CurStarLvl, 0);
        const change = curStarLvl === -1 ? tryInitTreasure(s, tid) : tryUpgradeTreasure(s, tid);
        if (!change) {
          return [
            { name: "SCTreasureUpgrade", obj: { Change: {} } },
            { name: "SCTreasureListResp", obj: treasureListObj(s) }
          ];
        }
        api.evaluateTasks(s);
        store.save();
        const rec = treasureState(s).list[String(tid)];
        return [
          { name: "SCTreasureUpgrade", obj: { Change: change } },
          { name: "SCTreasureDeltaResp", obj: { RoleId: num(s.player.roleId), Deltas: [treasureStructObj(rec)] } },
          { name: "SCTreasureListResp", obj: treasureListObj(s) },
          api.itemListPush(s)
        ];
      },

      CSTreasureOneKeyUpgradeReq: function (ctx, body) {
        const s = store.get();
        const st = treasureState(s);
        const rawTids = Array.isArray(body && body.TreasureIds) ? body.TreasureIds.map(num) : [];
        const rawBids = Array.isArray(body && body.BookIds) ? body.BookIds.map(num) : [];
        const seenT = {};
        const tids = rawTids.filter(function (id) { if (!(id > 0) || seenT[String(id)]) return false; seenT[String(id)] = true; return true; });
        const seenB = {};
        const bids = rawBids.filter(function (id) { if (!(id > 0) || seenB[String(id)]) return false; seenB[String(id)] = true; return true; });
        const treasureChanges = [];
        const bookChanges = [];
        let anyChange = false;

        tids.forEach(function (tid) {
          const row = treasureRowById(tid);
          if (!row) return;
          let oldStar = 0;
          let newStar = 0;
          const existing = st.list[String(tid)];
          if (existing) {
            oldStar = Math.max(1, num(existing.star, 1));
            newStar = oldStar;
            let up = null;
            while ((up = tryUpgradeTreasure(s, tid))) {
              newStar = up.NewStarLv;
              anyChange = true;
            }
          } else {
            const init = tryInitTreasure(s, tid);
            if (init) {
              oldStar = 0;
              newStar = init.NewStarLv;
              anyChange = true;
              let up = null;
              while ((up = tryUpgradeTreasure(s, tid))) {
                newStar = up.NewStarLv;
              }
            }
          }
          if (newStar > oldStar) {
            treasureChanges.push({ Id: tid, OldStarLv: oldStar, NewStarLv: newStar });
          }
        });

        bids.forEach(function (bid) {
          let oldLv = num(st.books[String(bid)], 0);
          let newLv = oldLv;
          if (oldLv <= 0) {
            const init = tryInitBook(s, bid);
            if (init) {
              oldLv = 0;
              newLv = init.NewBookLv;
              anyChange = true;
              let up = null;
              while ((up = tryLvUpBook(s, bid))) newLv = up.NewBookLv;
            }
          } else {
            let up = null;
            while ((up = tryLvUpBook(s, bid))) {
              newLv = up.NewBookLv;
              anyChange = true;
            }
          }
          if (newLv > oldLv) {
            bookChanges.push({ BookId: bid, OldBookLv: oldLv, NewBookLv: newLv });
          }
        });

        if (anyChange) {
          api.evaluateTasks(s);
          store.save();
        }
        const out = [
          { name: "SCTreasureOneKeyUpgradeResp", obj: { TreasureChanges: treasureChanges, BookChanges: bookChanges } },
          { name: "SCTreasureListResp", obj: treasureListObj(s) }
        ];
        if (treasureChanges.length) {
          const deltas = treasureChanges.map(function (c) {
            return treasureStructObj(st.list[String(c.Id)]);
          }).filter(function (x) { return x.TreasureId > 0; });
          out.push({ name: "SCTreasureDeltaResp", obj: { RoleId: num(s.player.roleId), Deltas: deltas } });
        }
        if (anyChange) out.push(api.itemListPush(s));
        return out;
      },

      CSTreasureRedeemDebrisReq: function (ctx, body) {
        const s = store.get();
        const tid = num(body && body.TreasureId);
        const want = Math.floor(num(body && body.DebrisNum, 0));
        const row = treasureRowById(tid);
        const fail = function () {
          return [{ name: "SCTreasureRedeemDebrisResp", obj: {} }];
        };
        if (!row || !(want > 0)) return fail();
        const debris = num(row.debris);
        const per = Math.max(1, num(row.debris_convert, 1));
        if (!(debris > 0) || !(per > 0)) return fail();
        const needUniversal = want * per;
        if (!C.hasItem(s, UNIVERSAL_DEBRIS_ID, needUniversal)) return fail();
        if (!C.consumeItem(s, UNIVERSAL_DEBRIS_ID, needUniversal)) return fail();
        C.grantItems(s, [{ ItemId: debris, ItemNum: want }]);
        store.save();
        return [
          { name: "SCTreasureRedeemDebrisResp", obj: {} },
          api.itemListPush(s)
        ];
      },

      CSTreasureStarUpOneKey: function (ctx, body) {
        const s = store.get();
        const st = treasureState(s);
        const raw = Array.isArray(body && body.TreasureIds) ? body.TreasureIds.map(num) : [];
        const seen = {};
        const tids = raw.filter(function (id) { if (!(id > 0) || seen[String(id)]) return false; seen[String(id)] = true; return true; });
        const changes = [];
        tids.forEach(function (tid) {
          const rec = st.list[String(tid)];
          if (!rec) return;
          const oldStar = Math.max(1, num(rec.star, 1));
          let newStar = oldStar;
          let up = null;
          while ((up = tryUpgradeTreasure(s, tid))) newStar = up.NewStarLv;
          if (newStar > oldStar) {
            changes.push({ Id: tid, OldStarLv: oldStar, NewStarLv: newStar });
          }
        });
        if (changes.length) {
          api.evaluateTasks(s);
          store.save();
        }
        const out = [
          { name: "SCTreasureStarUpOneKey", obj: { Changes: changes } },
          { name: "SCTreasureListResp", obj: treasureListObj(s) }
        ];
        if (changes.length) {
          const deltas = changes.map(function (c) { return treasureStructObj(st.list[String(c.Id)]); });
          out.push({ name: "SCTreasureDeltaResp", obj: { RoleId: num(s.player.roleId), Deltas: deltas } });
          out.push(api.itemListPush(s));
        }
        return out;
      },

      CSTreasureBookInitReq: function (ctx, body) {
        const s = store.get();
        const bid = num(body && body.BookId);
        const change = tryInitBook(s, bid);
        if (change) {
          api.evaluateTasks(s);
          store.save();
        }
        return [
          { name: "SCTreasureBookInitResp", obj: { BookId: bid } },
          { name: "SCTreasureListResp", obj: treasureListObj(s) }
        ];
      },

      CSTreasureBookLvUpReq: function (ctx, body) {
        const s = store.get();
        const bid = num(body && body.BookId);
        const change = tryLvUpBook(s, bid);
        if (change) {
          api.evaluateTasks(s);
          store.save();
        }
        return [
          { name: "SCTreasureBookLvUpResp", obj: { BookId: bid } },
          { name: "SCTreasureListResp", obj: treasureListObj(s) }
        ];
      },

      CSTreasureBookLvUpOneKeyReq: function (ctx, body) {
        const s = store.get();
        const st = treasureState(s);
        const raw = Array.isArray(body && body.BookIds) ? body.BookIds.map(num) : [];
        const ids = raw.length ? raw : allBookIds();
        const seen = {};
        const bids = ids.filter(function (id) { if (!(id > 0) || seen[String(id)]) return false; seen[String(id)] = true; return true; });
        const bookChanges = [];
        bids.forEach(function (bid) {
          let oldLv = num(st.books[String(bid)], 0);
          let newLv = oldLv;
          if (oldLv <= 0) {
            const init = tryInitBook(s, bid);
            if (init) {
              oldLv = 0;
              newLv = init.NewBookLv;
              let up = null;
              while ((up = tryLvUpBook(s, bid))) newLv = up.NewBookLv;
            }
          } else {
            let up = null;
            while ((up = tryLvUpBook(s, bid))) newLv = up.NewBookLv;
          }
          if (newLv > oldLv) {
            bookChanges.push({ BookId: bid, OldBookLv: oldLv, NewBookLv: newLv });
          }
        });
        if (bookChanges.length) {
          api.evaluateTasks(s);
          store.save();
        }
        const out = [
          { name: "SCTreasureBookLvUpOneKeyResp", obj: {} },
          { name: "SCTreasureListResp", obj: treasureListObj(s) }
        ];
        if (bookChanges.length) {
          out.push({
            name: "SCTreasureOneKeyUpgradeResp",
            obj: { TreasureChanges: [], BookChanges: bookChanges }
          });
        }
        return out;
      }
    },
    responseNames: {
      CSTreasureInitReq: "SCTreasureInitResp",
      CSTreasureUpgrade: "SCTreasureUpgrade",
      CSTreasureOneKeyUpgradeReq: "SCTreasureOneKeyUpgradeResp",
      CSTreasureRedeemDebrisReq: "SCTreasureRedeemDebrisResp",
      CSTreasureStarUpOneKey: "SCTreasureStarUpOneKey",
      CSTreasureBookInitReq: "SCTreasureBookInitResp",
      CSTreasureBookLvUpReq: "SCTreasureBookLvUpResp",
      CSTreasureBookLvUpOneKeyReq: "SCTreasureBookLvUpOneKeyResp"
    }
  };
};
