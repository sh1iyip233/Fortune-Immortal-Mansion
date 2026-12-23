"use strict";
/*
 * 拍卖行 / 寄售订单（CSBid*）。
 * Shared orders live in world_state.bid so different local accounts can place,
 * query, buy and cancel orders against each other.
 */

module.exports = function createAuctionHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function bidState() {
    const w = C.worldData();
    if (!w.bid || typeof w.bid !== "object") w.bid = {};
    const st = w.bid;
    if (!st.orders || typeof st.orders !== "object") st.orders = {};
    if (!st.pendingCredit || typeof st.pendingCredit !== "object") st.pendingCredit = {};
    if (!(num(st.nextOrderId) >= 100000)) st.nextOrderId = 100001;
    return st;
  }

  function cleanPrice(raw) {
    const out = {};
    if (!raw || typeof raw !== "object") return out;
    Object.keys(raw).forEach(function (k) {
      const itemId = Math.floor(num(k));
      const amount = Math.floor(num(raw[k]));
      if (itemId > 0 && amount > 0) out[String(itemId)] = amount;
    });
    return out;
  }

  function priceTotalEntries(price) {
    return Object.keys(price || {}).length;
  }

  function canPay(st, price) {
    return Object.keys(price || {}).every(function (k) {
      return num(st.items && st.items[k]) >= num(price[k]);
    });
  }

  function payPrice(st, price) {
    if (!canPay(st, price)) return false;
    Object.keys(price).forEach(function (k) {
      C.consumeItem(st, Number(k), num(price[k]));
    });
    return true;
  }

  function creditPrice(st, price) {
    const granted = [];
    Object.keys(price || {}).forEach(function (k) {
      const itemId = Number(k);
      const count = num(price[k]);
      if (itemId > 0 && count > 0) {
        C.addItemRaw(st, itemId, count);
        granted.push({ ItemId: itemId, ItemNum: count });
      }
    });
    return granted;
  }

  function cleanEntity(raw, now) {
    if (!raw || typeof raw !== "object") return null;
    const e = raw;
    const cfgId = num(e.CfgId !== undefined ? e.CfgId : e.cfgId);
    const uniqueId = num(e.UniqueId !== undefined ? e.UniqueId : e.uniqueId);
    if (!(cfgId > 0) && !(uniqueId > 0)) return null;
    const slots = Array.isArray(e.GvgTreasureSlots) ? e.GvgTreasureSlots.map(function (slot) {
      const s = slot || {};
      const attrs = {};
      if (s.Attrs && typeof s.Attrs === "object") {
        Object.keys(s.Attrs).forEach(function (k) {
          const key = Number(k);
          const val = num(s.Attrs[k]);
          if (Number.isFinite(key) && val) attrs[String(key)] = val;
        });
      }
      return {
        No: num(s.No),
        SlotCfgId: num(s.SlotCfgId),
        AttrCfgId: num(s.AttrCfgId),
        Attrs: attrs
      };
    }) : [];
    return {
      UniqueId: uniqueId,
      CfgId: cfgId,
      SellMs: num(e.SellMs) || now,
      GvgTreasureSlots: slots,
      Score: num(e.Score),
      BidEnityStatus: 1,
      IsPutOn: true,
      Cp: num(e.Cp),
      LockStatus: !!e.LockStatus
    };
  }

  function bidItemObj(order) {
    const ent = order.entity || {};
    const entOut = {
      UniqueId: num(ent.UniqueId),
      CfgId: num(ent.CfgId),
      SellMs: num(ent.SellMs),
      GvgTreasureSlots: Array.isArray(ent.GvgTreasureSlots) ? ent.GvgTreasureSlots : [],
      Score: num(ent.Score),
      BidEnityStatus: num(ent.BidEnityStatus),
      IsPutOn: !!ent.IsPutOn,
      Cp: num(ent.Cp),
      LockStatus: !!ent.LockStatus
    };
    return {
      SellerRoleId: num(order.sellerRoleId),
      SellerServerId: num(order.sellerServerId, 1) || 1,
      SellMs: num(order.sellMs),
      BidShopItemStatus: num(order.status),
      BuyerRoleId: num(order.buyerRoleId),
      BuyerServerId: num(order.buyerServerId),
      Price: order.price || {},
      UpdateMs: num(order.updateMs),
      orderId: num(order.orderId),
      GvgTreasureEntity: entOut
    };
  }

  function isActive(order) {
    return order && num(order.status) === 3;
  }

  function visibleOrder(order, selfRoleId) {
    if (!order) return false;
    if (isActive(order)) return true;
    // Sold orders remain visible to both parties; canceled orders disappear.
    if (num(order.status) === 2) {
      return num(order.sellerRoleId) === num(selfRoleId) || num(order.buyerRoleId) === num(selfRoleId);
    }
    return false;
  }

  function flushPendingCredit(s) {
    const selfId = C.roleIdOf(s);
    const st = bidState();
    const pending = st.pendingCredit[String(selfId)];
    if (!Array.isArray(pending) || !pending.length) return;
    pending.forEach(function (p) {
      if (p && p.price) creditPrice(s, p.price);
    });
    delete st.pendingCredit[String(selfId)];
    C.save(s);
    C.saveWorld();
  }

  function creditSeller(sellerRoleId, price) {
    const ok = C.mutateRole(sellerRoleId, function (st) {
      creditPrice(st, price);
    });
    if (!ok) {
      const st = bidState();
      const key = String(num(sellerRoleId));
      if (!Array.isArray(st.pendingCredit[key])) st.pendingCredit[key] = [];
      st.pendingCredit[key].push({ price: price, ts: Date.now() });
    }
  }

  function findOrder(orderId) {
    const st = bidState();
    return st.orders[String(num(orderId))] || null;
  }

  return {
    handlers: {
      CSBidQueryOrder: function (ctx, body) {
        const s = store.get();
        flushPendingCredit(s);
        const st = bidState();
        const selfId = C.roleIdOf(s);
        const list = Object.keys(st.orders).map(function (k) { return st.orders[k]; })
          .filter(function (o) { return visibleOrder(o, selfId); })
          .sort(function (a, b) { return num(b.updateMs) - num(a.updateMs); })
          .map(bidItemObj);
        return [C.build("SCBidQueryOrder", { BidItems: list })];
      },

      CSBidPlaceOrder: function (ctx, body) {
        const s = store.get();
        flushPendingCredit(s);
        const now = Date.now();
        const price = cleanPrice(body && body.Price);
        const entity = cleanEntity(body && body.GvgTreasureEntity, now);
        if (!priceTotalEntries(price) || !entity) {
          return [C.build("SCBidPlaceOrder", { PlacedBidItem: {} })];
        }
        const st = bidState();
        const sellerId = C.roleIdOf(s);
        // Do not allow the same unique treasure to be listed twice concurrently.
        const dup = Object.keys(st.orders).some(function (k) {
          const o = st.orders[k];
          return isActive(o) && num(o.sellerRoleId) === sellerId &&
            num(o.entity && o.entity.UniqueId) > 0 &&
            num(o.entity.UniqueId) === num(entity.UniqueId);
        });
        if (dup) return [C.build("SCBidPlaceOrder", { PlacedBidItem: {} })];
        const orderId = num(st.nextOrderId);
        st.nextOrderId = orderId + 1;
        const order = {
          orderId: orderId,
          sellerRoleId: sellerId,
          sellerServerId: C.serverIdOf(s),
          sellMs: now,
          status: 3,
          buyerRoleId: 0,
          buyerServerId: 0,
          price: price,
          updateMs: now,
          entity: entity
        };
        st.orders[String(orderId)] = order;
        if (!s.bid || typeof s.bid !== "object") s.bid = {};
        if (!Array.isArray(s.bid.listedOrderIds)) s.bid.listedOrderIds = [];
        if (s.bid.listedOrderIds.indexOf(orderId) < 0) s.bid.listedOrderIds.push(orderId);
        C.save(s);
        C.saveWorld();
        return [C.build("SCBidPlaceOrder", { PlacedBidItem: bidItemObj(order) })];
      },

      CSBidCancelOrder: function (ctx, body) {
        const s = store.get();
        const orderId = num(body && body.OrderId);
        const order = findOrder(orderId);
        const selfId = C.roleIdOf(s);
        if (!order || num(order.sellerRoleId) !== selfId || !isActive(order)) {
          return [C.build("SCBidCancelOrder", { CanceledBidItem: {} })];
        }
        order.status = 0;
        order.updateMs = Date.now();
        if (order.entity) {
          order.entity.BidEnityStatus = 0;
          order.entity.IsPutOn = false;
        }
        if (s.bid && Array.isArray(s.bid.listedOrderIds)) {
          s.bid.listedOrderIds = s.bid.listedOrderIds.filter(function (id) { return num(id) !== orderId; });
        }
        C.save(s);
        C.saveWorld();
        return [C.build("SCBidCancelOrder", { CanceledBidItem: bidItemObj(order) })];
      },

      CSBidBuyOrder: function (ctx, body) {
        const s = store.get();
        flushPendingCredit(s);
        const orderId = num(body && body.OrderId);
        const order = findOrder(orderId);
        const buyerId = C.roleIdOf(s);
        if (!order || !isActive(order) || num(order.sellerRoleId) === buyerId) {
          return [C.build("SCBidBuyOrder", { BuyedBidItem: {} })];
        }
        const price = order.price || {};
        if (!payPrice(s, price)) {
          return [C.build("SCBidBuyOrder", { BuyedBidItem: {} })];
        }
        const now = Date.now();
        order.buyerRoleId = buyerId;
        order.buyerServerId = C.serverIdOf(s);
        order.status = 2;
        order.updateMs = now;
        if (order.entity) {
          order.entity.BidEnityStatus = 2;
          order.entity.IsPutOn = false;
        }
        const cfgId = num(order.entity && order.entity.CfgId);
        if (cfgId > 0) C.addItemRaw(s, cfgId, 1);
        if (!s.bid || typeof s.bid !== "object") s.bid = {};
        if (!Array.isArray(s.bid.boughtOrderIds)) s.bid.boughtOrderIds = [];
        if (s.bid.boughtOrderIds.indexOf(orderId) < 0) s.bid.boughtOrderIds.push(orderId);
        creditSeller(order.sellerRoleId, price);
        C.save(s);
        C.saveWorld();
        const out = [C.build("SCBidBuyOrder", { BuyedBidItem: bidItemObj(order) })];
        C.pushItems(s, out);
        return out;
      }
    },
    responseNames: {
      CSBidQueryOrder: "SCBidQueryOrder",
      CSBidPlaceOrder: "SCBidPlaceOrder",
      CSBidCancelOrder: "SCBidCancelOrder",
      CSBidBuyOrder: "SCBidBuyOrder"
    }
  };
};
