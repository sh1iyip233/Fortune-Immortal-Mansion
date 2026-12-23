"use strict";
/*
 * 红包（CSRedPacketSimpleListReq / CSRedPacketInfoReq / CSRecvRedPacketReq /
 * CSRedPacketRecvUpdateReq）。红包本体存在 world_state.redPackets，按玩家
 * 每日领取上限（10 次）与配置 hongbao_tbhongbao 的份数/过期时间校验。
 */

module.exports = function createRedPacketHandlers(api, C) {
  const store = C.store;
  const num = C.num;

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
    return packet;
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

  function isTopReward(packet, roleId) {
    // Deterministic pseudo-random: roughly 1/4 of claims roll the top reward.
    const seed = (num(packet.redPacketId) * 31 + num(roleId) * 17 + (packet.receivers ? packet.receivers.length : 0) * 7) % 4;
    return seed === 0;
  }

  return {
    handlers: {
      CSRedPacketSimpleListReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const roleId = num(body && body.RoleId) || selfId;
        const list = findPackets(body && body.RedPacketIds).map(simpleObj);
        return [C.build("SCRedPacketSimpleListResp", { RoleId: roleId, RedPackets: list })];
      },

      CSRedPacketInfoReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const roleId = num(body && body.RoleId) || selfId;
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
        if (!packet) {
          return [C.build("SCRecvRedPacketResp", { RoleId: roleId, RedPacket: {} })];
        }
        const now = Date.now();
        const daily = dailyState(s);
        const cfg = cfgById(packet.cfgId) || {};
        const maxNum = Math.max(1, num(cfg.number, 15) || 15);
        const already = (packet.receivers || []).some(function (r) { return num(r.roleId) === selfId; });
        const expired = num(packet.expireTime) > 0 && now > num(packet.expireTime);
        const full = (packet.receivers || []).length >= maxNum;
        if (!already && !expired && !full && daily.count < 10) {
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

      CSRedPacketRecvUpdateReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const roleId = num(body && body.RoleId) || selfId;
        const daily = dailyState(s);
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
    }
  };
};
