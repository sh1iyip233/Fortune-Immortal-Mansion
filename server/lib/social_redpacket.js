"use strict";
/*
 * 红包（CSRedPacketSimpleListReq / CSRedPacketInfoReq / CSRecvRedPacketReq /
 * CSRedPacketRecvUpdateReq）。红包本体存在 world_state.redPackets，按配置表
 * hongbao_tbhongbao 的份数/过期时间与常量表每日领取上限校验。
 *
 * 发红包没有独立的 CS 协议，由服务端自动触发（按配置批量生成世界红包）
 * 并向其他系统导出 issuePacket() 作为发放入口，使红包入口不再恒空。
 */

module.exports = function createRedPacketHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function rawConstant() {
    try {
      const rows = C.table("constant_tbconstant");
      return rows[0] || {};
    } catch (e) {
      return {};
    }
  }

  function hongbaoRows() {
    return C.table("hongbao_tbhongbao").filter(function (r) { return num(r && r.id) > 0; });
  }

  function dailyLimit() {
    const c = rawConstant();
    const fromCfg = num(c.hongbao_daily_limit) || num(c.chat_hongbao_limit) || 0;
    if (fromCfg > 0) return fromCfg;
    const rows = hongbaoRows();
    if (rows.length) return Math.max(1, num(rows[0].number, 10) || 10);
    return 10;
  }

  function rpState() {
    const w = C.worldData();
    if (!w.redPackets || typeof w.redPackets !== "object") w.redPackets = {};
    const st = w.redPackets;
    if (!st.packets || typeof st.packets !== "object") st.packets = {};
    if (!(num(st.nextId) >= 100001)) st.nextId = 100001;
    return st;
  }

  function cfgById(cfgId) {
    return C.table("hongbao_tbhongbao").find(function (r) { return num(r && r.id) === num(cfgId); }) || null;
  }

  function ensurePacket(packet) {
    if (!packet || typeof packet !== "object") return null;
    if (!Array.isArray(packet.receivers)) packet.receivers = [];
    if (!Array.isArray(packet.likeRoleIds)) packet.likeRoleIds = [];
    if (!Array.isArray(packet.skinList)) packet.skinList = [];
    if (!Number.isFinite(Number(packet.createTime))) packet.createTime = Date.now();
    if (!Number.isFinite(Number(packet.expireTime))) {
      const cfg = cfgById(packet.cfgId);
      const expSec = num(cfg && cfg.expired, 18000) || 18000;
      packet.expireTime = num(packet.createTime) + expSec * 1000;
    }
    if (!Number.isFinite(Number(packet.hideTimeTs))) packet.hideTimeTs = 0;
    if (typeof packet.topClaimed !== "boolean") packet.topClaimed = false;
    return packet;
  }

  function packetCapacity(packet) {
    const cfg = cfgById(packet && packet.cfgId) || {};
    return Math.max(1, num(cfg.number, 15) || 15);
  }

  function isPacketActive(packet, now) {
    const p = ensurePacket(packet);
    if (!p) return false;
    const nowMs = now || Date.now();
    if (num(p.hideTimeTs) > 0) return false;
    if (num(p.expireTime) <= nowMs) return false;
    return p.receivers.length < packetCapacity(p);
  }

  function receiverRoleIds(packet) {
    return (packet.receivers || []).map(function (r) { return num(r.roleId); });
  }

  function simpleObj(packet) {
    return {
      RedPacketId: num(packet.redPacketId),
      RedPacketCfgId: num(packet.cfgId),
      CreateTime: num(packet.createTime),
      ExpireTime: num(packet.expireTime),
      RecvRoleIds: receiverRoleIds(packet),
      SendRoleId: num(packet.sendRoleId),
      SendName: packet.sendName || "",
      SendHeadUrl: packet.sendHeadUrl || "",
      HideTimeTs: num(packet.hideTimeTs)
    };
  }

  function receiverObj(rec) {
    return {
      RoleId: num(rec.roleId),
      Name: rec.name || "",
      HeadUrl: "",
      ProfessionId: num(rec.professionId, 1) || 1,
      RecvTime: num(rec.recvTime),
      ItemId: num(rec.itemId),
      ItemNum: num(rec.itemNum),
      ContentId: num(rec.contentId),
      SkinList: Array.isArray(rec.skinList) ? rec.skinList.map(Number) : [],
      Sex: num(rec.sex, 1),
      IsRecv: true,
      FairyCurrentSkin: {},
      PbRoleLookStruct: { BmfbSkinId: 0, QueueBmfbSkins: {} }
    };
  }

  function infoObj(packet) {
    return {
      RedPacketId: num(packet.redPacketId),
      RedPacketCfgId: num(packet.cfgId),
      Receivers: (packet.receivers || []).map(receiverObj),
      CreateTime: num(packet.createTime),
      ExpireTime: num(packet.expireTime),
      SendRoleId: num(packet.sendRoleId),
      SendName: packet.sendName || "",
      SendHeadUrl: packet.sendHeadUrl || "",
      SendProfessionId: num(packet.sendProfessionId, 1) || 1,
      SendRealm: num(packet.sendRealm, 1) || 1,
      LikeRoleIds: Array.isArray(packet.likeRoleIds) ? packet.likeRoleIds.map(Number) : [],
      SkinList: Array.isArray(packet.skinList) ? packet.skinList.map(Number) : []
    };
  }

  function findPackets(ids) {
    const st = rpState();
    const wanted = Array.isArray(ids) ? ids.map(Number).filter(function (x) { return x > 0; }) : [];
    let list;
    if (wanted.length) {
      list = wanted.map(function (id) { return ensurePacket(st.packets[String(id)]); })
        .filter(function (p) { return !!p; });
    } else {
      list = Object.keys(st.packets).map(function (k) { return ensurePacket(st.packets[k]); })
        .filter(function (p) { return !!p; });
    }
    list.sort(function (a, b) { return num(b.createTime) - num(a.createTime); });
    return list;
  }

  function dailyState(s) {
    const today = C.todayKey(Date.now());
    if (!s.redPacket || typeof s.redPacket !== "object") s.redPacket = { day: "", count: 0, last: 0 };
    if (s.redPacket.day !== today) {
      s.redPacket.day = today;
      s.redPacket.count = 0;
      s.redPacket.last = 0;
    }
    if (!Number.isFinite(Number(s.redPacket.count))) s.redPacket.count = 0;
    if (!Number.isFinite(Number(s.redPacket.last))) s.redPacket.last = 0;
    return s.redPacket;
  }

  // 真随机：每个红包最多产生一个手气最佳；按剩余份额计算概率，
  // 一旦有人领取 top_reward 后续不再产出。
  function isTopReward(packet, roleId) {
    const cfg = cfgById(packet.cfgId) || {};
    const topId = num(cfg.top_reward, 201) || 201;
    const receivers = packet.receivers || [];
    if (packet.topClaimed || receivers.some(function (r) { return num(r.contentId) === topId; })) {
      packet.topClaimed = true;
      return false;
    }
    const maxNum = packetCapacity(packet);
    const remaining = Math.max(1, maxNum - receivers.length);
    if (Math.random() < (1 / remaining)) {
      packet.topClaimed = true;
      return true;
    }
    return false;
  }

  function createPacket(st, opts) {
    const o = opts || {};
    const cfgs = hongbaoRows();
    const cfg = (o.cfgId > 0 ? cfgById(o.cfgId) : null) || cfgs[0] || null;
    if (!cfg) return null;
    const now = num(o.now, Date.now()) || Date.now();
    const id = num(st.nextId, 100001);
    st.nextId = id + 1;
    const expSec = num(cfg.expired, 18000) || 18000;
    const packet = {
      redPacketId: id,
      cfgId: num(cfg.id),
      sendRoleId: num(o.sendRoleId),
      sendName: o.sendName || "天道赐福",
      sendHeadUrl: o.sendHeadUrl || "",
      sendProfessionId: num(o.sendProfessionId, 1) || 1,
      sendRealm: num(o.sendRealm, 1) || 1,
      createTime: now,
      expireTime: now + expSec * 1000,
      hideTimeTs: 0,
      likeRoleIds: [],
      skinList: [],
      receivers: [],
      topClaimed: false
    };
    st.packets[String(id)] = packet;
    return packet;
  }

  // 服务端自动触发：每个配置档位至少保留 1 个当前可抢的世界红包。
  function ensureAutoPackets(nowMs) {
    const st = rpState();
    const now = num(nowMs, Date.now()) || Date.now();
    let changed = false;
    const keys = Object.keys(st.packets);
    // 清理过期超过 24 小时的历史红包，避免 world_state 无限膨胀。
    keys.forEach(function (k) {
      const p = ensurePacket(st.packets[k]);
      if (!p) { delete st.packets[k]; changed = true; return; }
      if (num(p.expireTime) + 24 * 3600 * 1000 < now) {
        delete st.packets[k];
        changed = true;
      }
    });
    const cfgs = hongbaoRows();
    cfgs.forEach(function (cfg) {
      const cid = num(cfg.id);
      if (!(cid > 0)) return;
      const hasActive = Object.keys(st.packets).some(function (k) {
        const p = ensurePacket(st.packets[k]);
        return p && num(p.cfgId) === cid && isPacketActive(p, now);
      });
      if (!hasActive) {
        createPacket(st, {
          cfgId: cid,
          sendRoleId: 0,
          sendName: "天道赐福",
          sendProfessionId: 1,
          sendRealm: 1,
          now: now
        });
        changed = true;
      }
    });
    if (changed) C.saveWorld();
    return changed;
  }

  // 对外发红包入口（供其他业务/系统触发使用）。
  function issuePacket(sender, cfgId, opts) {
    const o = opts || {};
    const st = rpState();
    const cfg = cfgById(cfgId);
    if (!cfg) return null;
    const senderState = sender && typeof sender === "object"
      ? (sender.player ? sender : C.findRoleState(num(sender)))
      : (sender > 0 ? C.findRoleState(num(sender)) : null);
    const sendRoleId = senderState ? C.roleIdOf(senderState) : num(o.sendRoleId);
    const now = num(o.now, Date.now()) || Date.now();
    const p = senderState ? senderState.player || {} : {};
    const packet = createPacket(st, {
      cfgId: num(cfg.id),
      sendRoleId: sendRoleId,
      sendName: o.sendName || p.name || "天道赐福",
      sendHeadUrl: o.sendHeadUrl || p.avatarUrl || "",
      sendProfessionId: num(o.sendProfessionId, num(p.professionId, 1)) || 1,
      sendRealm: num(o.sendRealm, num(p.realm, 1)) || 1,
      now: now
    });
    if (packet) C.saveWorld();
    return packet ? { name: "SCRedPacketSimpleListResp", packet: simpleObj(packet) } : null;
  }

  function recomputeDaily(s, nowMs) {
    const st = rpState();
    const selfId = C.roleIdOf(s);
    const daily = dailyState(s);
    const today = C.todayKey(nowMs);
    let cnt = 0;
    let last = 0;
    Object.keys(st.packets).forEach(function (k) {
      const p = ensurePacket(st.packets[k]);
      if (!p) return;
      (p.receivers || []).forEach(function (r) {
        if (num(r.roleId) !== selfId) return;
        if (C.todayKey(num(r.recvTime) || nowMs) !== today) return;
        cnt += 1;
        last = Math.max(last, num(r.recvTime));
      });
    });
    if (cnt > num(daily.count)) daily.count = cnt;
    if (last > num(daily.last)) daily.last = last;
    return daily;
  }

  function loginPushes(s) {
    try {
      ensureAutoPackets(Date.now());
      const selfId = C.roleIdOf(s);
      if (!(selfId > 0)) return [];
      const now = Date.now();
      const list = findPackets([]).filter(function (p) {
        return isPacketActive(p, now) && receiverRoleIds(p).indexOf(selfId) < 0;
      }).map(simpleObj);
      if (!list.length) return [];
      return [C.build("SCRedPacketSimpleListResp", { RoleId: selfId, RedPackets: list })];
    } catch (e) {
      console.warn("[social_redpacket] loginPushes failed:", e && e.message);
      return [];
    }
  }

  return {
    handlers: {
      CSRedPacketSimpleListReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const roleId = num(body && body.RoleId) || selfId;
        ensureAutoPackets(Date.now());
        const list = findPackets(body && body.RedPacketIds).map(simpleObj);
        return [C.build("SCRedPacketSimpleListResp", { RoleId: roleId, RedPackets: list })];
      },

      CSRedPacketInfoReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const roleId = num(body && body.RoleId) || selfId;
        ensureAutoPackets(Date.now());
        const list = findPackets(body && body.RedPacketIds).map(infoObj);
        return [C.build("SCRedPacketInfoResp", { RoleId: roleId, RedPackets: list })];
      },

      CSRecvRedPacketReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const roleId = num(body && body.RoleId) || selfId;
        const packetId = num(body && body.RedPacketId);
        const st = rpState();
        const packet = ensurePacket(st.packets[String(packetId)]);
        if (!packet || roleId !== selfId) {
          return [C.build("SCRecvRedPacketResp", { RoleId: roleId, RedPacket: packet ? infoObj(packet) : {} })];
        }
        const now = Date.now();
        const daily = dailyState(s);
        const cfg = cfgById(packet.cfgId) || {};
        const maxNum = packetCapacity(packet);
        const already = (packet.receivers || []).some(function (r) { return num(r.roleId) === selfId; });
        const expired = num(packet.expireTime) > 0 && now > num(packet.expireTime);
        const full = (packet.receivers || []).length >= maxNum;
        if (!already && !expired && !full && num(daily.count) < dailyLimit()) {
          const top = isTopReward(packet, selfId);
          const rewardContent = num(cfg.reward_content, 101) || 101;
          const topReward = num(cfg.top_reward, 201) || 201;
          const contentId = top ? topReward : rewardContent;
          const p = s.player || {};
          packet.receivers.push({
            roleId: selfId,
            name: p.name || "道友",
            professionId: num(p.professionId, 1) || 1,
            sex: num(p.sex, 1),
            recvTime: now,
            itemId: contentId,
            itemNum: 1,
            contentId: contentId,
            skinList: []
          });
          C.addItemRaw(s, contentId, 1);
          daily.count = num(daily.count) + 1;
          daily.last = now;
          C.save(s);
          C.saveWorld();
          const out = [C.build("SCRecvRedPacketResp", { RoleId: roleId, RedPacket: infoObj(packet) })];
          C.pushItems(s, out);
          return out;
        }
        return [C.build("SCRecvRedPacketResp", { RoleId: roleId, RedPacket: infoObj(packet) })];
      },

      // 只读同步当前角色今日红包领取统计（不凭空累加次数），并确保世界红包可抢。
      CSRedPacketRecvUpdateReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const roleId = num(body && body.RoleId) || selfId;
        ensureAutoPackets(Date.now());
        const daily = recomputeDaily(s, Date.now());
        C.save(s);
        return [C.build("SCRedPacketRecvUpdateResp", {
          RoleId: roleId,
          LastRecvTime: num(daily.last),
          TodayRecvCnt: num(daily.count)
        })];
      }
    },
    responseNames: {
      CSRedPacketSimpleListReq: "SCRedPacketSimpleListResp",
      CSRedPacketInfoReq: "SCRedPacketInfoResp",
      CSRecvRedPacketReq: "SCRecvRedPacketResp",
      CSRedPacketRecvUpdateReq: "SCRedPacketRecvUpdateResp"
    },
    issuePacket: issuePacket,
    autoTrigger: ensureAutoPackets,
    loginPushes: loginPushes
  };
};
