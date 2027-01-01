"use strict";
/*
 * 师徒系统（ShiTu / ShiFu / TuDi / BaiShi）全量协议。
 * 关系与申请落档在各角色存档 s.shitu.*，跨账号查询/审批通过 store 的
 * 多存档切换完成；任务奖励、灌顶、传承装备均真实改动双方存档。
 */

module.exports = function createShiTuHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function emptyShiTu() {
    return {
      shifuId: 0,
      tudiIds: [],
      sent: [],
      received: [],
      rewardedTasks: [],
      sentStatus: 0,
      givenStatus: 0,
      gearCfgId: 0,
      gearUniqueId: 0,
      getBuffTime: 0,
      giveBuffTime: 0,
      lastLeaveShiFuTime: 0,
      lastLeaveTuDiTime: 0,
      lastRevokeTime: 0,
      baiShiStatus: 0,
      guanDingFairyIds: [],
      ruleText: "",
      pendingGear: null
    };
  }

  function shituState(s) {
    if (!s.shitu || typeof s.shitu !== "object") s.shitu = emptyShiTu();
    const st = s.shitu;
    ["sent", "received", "rewardedTasks", "tudiIds", "guanDingFairyIds"].forEach(function (k) {
      if (!Array.isArray(st[k])) st[k] = [];
    });
    ["shifuId", "sentStatus", "givenStatus", "gearCfgId", "gearUniqueId", "getBuffTime",
      "giveBuffTime", "lastLeaveShiFuTime", "lastLeaveTuDiTime", "lastRevokeTime", "baiShiStatus"].forEach(function (k) {
      if (!Number.isFinite(Number(st[k]))) st[k] = 0;
    });
    if (typeof st.ruleText !== "string") st.ruleText = "";
    if (st.pendingGear === undefined) st.pendingGear = null;
    return st;
  }

  function constant() {
    const rows = C.table("shitu_tbshituconstant");
    return rows[0] || {};
  }

  function maxTudi(s) {
    const c = constant();
    const base = Math.max(1, num(c.tudi_maximum, 1) || 1);
    // The official hudao table caps disciples at different realm levels.
    const table = Array.isArray(c.hudao_maximum) ? c.hudao_maximum : [];
    const lv = roleRealm(s);
    let cap = base;
    table.forEach(function (pair) {
      if (Array.isArray(pair) && lv >= num(pair[0]) && num(pair[1]) > cap) cap = num(pair[1]);
    });
    return cap;
  }

  function mainCityLv(s) {
    if (!s) return 1;
    const lv = typeof api.buildingLevel === "function" ? num(api.buildingLevel(s, 1001), 1) : 1;
    return lv > 0 ? lv : 1;
  }

  function roleRealm(s) {
    return Math.max(1, num(s && s.player && s.player.realm, 1) || 1);
  }

  function roleName(s, roleId) {
    if (s && s.player && s.player.name) return s.player.name;
    const entry = C.findRoleEntry(roleId);
    return entry && entry.name ? entry.name : ("道友" + num(roleId));
  }

  function shiTuInfoObj(st, opts) {
    const o = opts || {};
    if (!st || !st.player) {
      const rid = num(o.roleId);
      return {
        RoleId: rid,
        Name: o.name || ("道友" + rid),
        Icon: "",
        MainCityLv: 1,
        Cp: 1,
        Text: o.text || "",
        GuildName: "",
        LastUpdateTime: Date.now(),
        IsOnline: false,
        ProfessionId: 1,
        FaBaoSkinId: 0,
        FaBaoCfgId: 0,
        SkinList: [],
        HuDaoStatus: 0,
        ShiTuRule: ""
      };
    }
    const p = st.player || {};
    const sh = shituState(st);
    const g = st.guild || null;
    return {
      RoleId: num(p.roleId),
      Name: p.name || "道友",
      Icon: "",
      MainCityLv: mainCityLv(st),
      Cp: typeof api.playerCombatScore === "function" ? Math.max(1, Math.round(num(api.playerCombatScore(st)))) : 1,
      Text: o.text !== undefined ? String(o.text) : String(sh.ruleText || ""),
      GuildName: g ? (g.name || "") : "",
      LastUpdateTime: Date.now(),
      IsOnline: !!o.online,
      ProfessionId: num(p.professionId, 1) || 1,
      FaBaoSkinId: 0,
      FaBaoCfgId: 0,
      SkinList: [],
      HuDaoStatus: 0,
      ShiTuRule: String(sh.ruleText || "")
    };
  }

  function applyListObj(entries, withText) {
    const out = [];
    (entries || []).forEach(function (rec) {
      const targetId = num(rec && rec.roleId);
      if (!targetId) return;
      const entry = C.findRoleEntry(targetId);
      if (entry && entry.state) {
        out.push(shiTuInfoObj(entry.state, { roleId: targetId, name: rec.name, text: rec.text, online: false }));
      } else {
        out.push(shiTuInfoObj(null, { roleId: targetId, name: rec.name, text: rec.text }));
      }
    });
    return out;
  }

  function findApply(list, infoType, roleId) {
    return (list || []).findIndex(function (r) {
      return num(r && r.infoType) === num(infoType) && num(r && r.roleId) === num(roleId);
    });
  }

  function pushUpdates(ctx, roleId, frames) {
    if (!ctx || typeof ctx.pushToRole !== "function" || !Array.isArray(frames) || !frames.length) return;
    try { ctx.pushToRole(roleId, frames); } catch (e) {}
  }

  function notifyBoth(ctx, masterId, discipleId, extra) {
    const masterSt = C.findRoleState(masterId);
    const discipleSt = C.findRoleState(discipleId);
    const ex = extra || {};
    if (discipleSt) {
      pushUpdates(ctx, discipleId, [{
        name: "SCShiTuInfoUpdateNotify",
        obj: Object.assign({ AddShiFuInfo: shiTuInfoObj(masterSt) }, ex.disciple || {})
      }]);
    }
    if (masterSt) {
      pushUpdates(ctx, masterId, [{
        name: "SCShiTuInfoUpdateNotify",
        obj: Object.assign({ AddTuDiInfo: shiTuInfoObj(discipleSt) }, ex.master || {})
      }]);
    }
  }

  function sendApply(ctx, body) {
    const s = store.get();
    const selfId = C.roleIdOf(s);
    const infoType = num(body && body.InfoType) === 2 ? 2 : 1;
    const targetId = num(body && body.RoleId);
    const rawText = String((body && body.Text) || "");
    const c = constant();
    const maxLen = infoType === 1 ? num(c.baishi_word_limit, 25) || 25 : num(c.shimen_word_rule_limit, 50) || 50;
    const text = rawText.slice(0, maxLen);
    const fail = function () {
      return [C.build("SCSendShiTuApplyResp", { InfoType: infoType, Info: {} })];
    };
    if (!targetId || targetId === selfId) return fail();
    const targetEntry = C.findRoleEntry(targetId);
    if (!targetEntry || !targetEntry.state) return fail();
    const selfSh = shituState(s);
    const targetSh = shituState(targetEntry.state);
    const sentLimit = infoType === 1
      ? (num(c.baishi_sent_maximum, 5) || 5)
      : (num(c.shoutu_sent_maximum, 5) || 5);
    const sentCount = selfSh.sent.filter(function (r) { return num(r && r.infoType) === infoType; }).length;
    if (sentCount >= sentLimit) return fail();
    if (findApply(selfSh.sent, infoType, targetId) >= 0) return fail();
    if (infoType === 1) {
      // 拜师：自己无师父，对方可收徒且未满
      if (num(selfSh.shifuId) > 0) return fail();
      const masterSt = targetEntry.state;
      const masterSh = targetSh;
      if (roleRealm(s) < num(c.tudi_con, 11)) return fail();
      if (roleRealm(masterSt) < num(c.shoutu_con, 15)) return fail();
      if (num(masterSh.shifuId) === selfId) return fail();
      if (masterSh.tudiIds.some(function (id) { return num(id) === selfId; })) return fail();
      if (masterSh.tudiIds.length >= maxTudi(masterSt)) return fail();
    } else {
      // 收徒：自己可收徒且未满，对方无师父
      if (roleRealm(s) < num(c.shoutu_con, 15)) return fail();
      if (roleRealm(targetEntry.state) < num(c.tudi_con, 11)) return fail();
      if (num(targetSh.shifuId) > 0) return fail();
      if (selfSh.tudiIds.some(function (id) { return num(id) === targetId; })) return fail();
      if (selfSh.tudiIds.length >= maxTudi(s)) return fail();
    }
    const rec = { infoType: infoType, roleId: targetId, text: text, ts: Date.now(), name: targetEntry.name || "" };
    selfSh.sent.push(rec);
    const otherRec = { infoType: infoType, roleId: selfId, text: text, ts: rec.ts, name: s.player ? (s.player.name || "") : "" };
    C.mutateRole(targetId, function (ts) {
      const tsh = shituState(ts);
      if (findApply(tsh.received, infoType, selfId) < 0) tsh.received.push(otherRec);
    });
    C.save(s);
    // 推送师徒申请给对端（对端收到最新的已收申请列表）。
    const freshTarget = C.findRoleState(targetId) || targetEntry.state;
    const freshSh = freshTarget ? shituState(freshTarget) : targetSh;
    const targetApplyInfos = applyListObj(freshSh.received.filter(function (r) { return num(r.infoType) === infoType; }), true);
    pushUpdates(ctx, targetId, [
      C.build("SCGetShiTuReceivedAppliesResp", { InfoType: infoType, Infos: targetApplyInfos }),
      C.build("SCShiTuInfoUpdateNotify", { SentStatus: num(freshSh.sentStatus) })
    ]);
    return [C.build("SCSendShiTuApplyResp", {
      InfoType: infoType,
      Info: shiTuInfoObj(targetEntry.state, { text: text, online: false, name: targetEntry.name || "" })
    })];
  }

  function revokeApply(ctx, body) {
    const s = store.get();
    const selfId = C.roleIdOf(s);
    const infoType = num(body && body.InfoType) === 2 ? 2 : 1;
    const targetId = num(body && body.RoleId);
    const selfSh = shituState(s);
    const idx = findApply(selfSh.sent, infoType, targetId);
    if (idx >= 0) selfSh.sent.splice(idx, 1);
    selfSh.lastRevokeTime = Date.now();
    if (targetId > 0) {
      C.mutateRole(targetId, function (ts) {
        const tsh = shituState(ts);
        const j = findApply(tsh.received, infoType, selfId);
        if (j >= 0) tsh.received.splice(j, 1);
      });
    }
    C.save(s);
    return [C.build("SCRevokeShiTuApplyResp", { InfoType: infoType, RoleId: targetId })];
  }

  function handleReceivedApply(ctx, body) {
    const s = store.get();
    const selfId = C.roleIdOf(s);
    const infoType = num(body && body.InfoType) === 2 ? 2 : 1;
    const otherId = num(body && body.RoleId);
    const accept = !!(body && body.IsAccept);
    const selfSh = shituState(s);
    const idx = findApply(selfSh.received, infoType, otherId);
    const failResp = function () {
      return [C.build("SCHandleShiTuReceivedApplyResp", {
        InfoType: infoType,
        RoleId: otherId,
        IsAccept: false,
        SentInfos: applyListObj(selfSh.sent.filter(function (r) { return num(r.infoType) === infoType; })),
        ReceivedInfos: applyListObj(selfSh.received.filter(function (r) { return num(r.infoType) === infoType; }))
      })];
    };
    if (idx < 0 || !otherId) return failResp();
    const apply = selfSh.received[idx];
    const otherEntry = C.findRoleEntry(otherId);
    if (!otherEntry || !otherEntry.state) return failResp();
    const otherSt = otherEntry.state;
    const otherSh = shituState(otherSt);
    if (accept) {
      const callerIsMaster = infoType === 1;
      const masterSt = callerIsMaster ? s : otherSt;
      const discipleSt = callerIsMaster ? otherSt : s;
      const masterSh = callerIsMaster ? selfSh : otherSh;
      const discipleSh = callerIsMaster ? otherSh : selfSh;
      const masterId = C.roleIdOf(masterSt);
      const discipleId = C.roleIdOf(discipleSt);
      if (masterId === discipleId) return failResp();
      const alreadyMaster = masterSh.tudiIds.some(function (id) { return num(id) === discipleId; });
      const alreadyDisciple = num(discipleSh.shifuId) === masterId;
      if (!alreadyMaster && masterSh.tudiIds.length >= maxTudi(masterSt)) return failResp();
      if (!alreadyDisciple && num(discipleSh.shifuId) > 0) return failResp();
      // 清掉双方之间所有待处理申请，再把关系落到双方存档。
      discipleSh.received = discipleSh.received.filter(function (r) {
        return !(num(r.roleId) === masterId && (num(r.infoType) === 2 || num(r.infoType) === 1));
      });
      discipleSh.sent = discipleSh.sent.filter(function (r) {
        return !(num(r.roleId) === masterId);
      });
      if (!alreadyMaster) masterSh.tudiIds.push(discipleId);
      if (!alreadyDisciple) {
        discipleSh.shifuId = masterId;
        discipleSh.lastLeaveShiFuTime = 0;
      }
      masterSh.received = masterSh.received.filter(function (r) { return num(r.roleId) !== discipleId; });
      masterSh.sent = masterSh.sent.filter(function (r) { return num(r.roleId) !== discipleId; });
      if (!callerIsMaster) {
        // 当前存档是徒弟，需要同步更新对方（师父）存档
        C.mutateRole(masterId, function (ms) {
          const msh = shituState(ms);
          if (!msh.tudiIds.some(function (id) { return num(id) === discipleId; })) msh.tudiIds.push(discipleId);
          msh.received = msh.received.filter(function (r) { return num(r.roleId) !== discipleId; });
          msh.sent = msh.sent.filter(function (r) { return num(r.roleId) !== discipleId; });
        });
      }
      C.save(s);
      if (callerIsMaster) {
        // self is master; other is disciple, persist disciple via mutateRole
        C.mutateRole(discipleId, function (ds) {
          const dsh = shituState(ds);
          dsh.shifuId = masterId;
          dsh.received = dsh.received.filter(function (r) { return num(r.roleId) !== masterId; });
          dsh.sent = dsh.sent.filter(function (r) { return num(r.roleId) !== masterId; });
          dsh.lastLeaveShiFuTime = 0;
        });
      }
      // Disciple sent apply was already removed above (if caller is disciple we removed from selfSh.sent too).
      const notify = {
        disciple: { AddShiFuInfo: shiTuInfoObj(masterSt) },
        master: { AddTuDiInfo: shiTuInfoObj(discipleSt) }
      };
      if (callerIsMaster) delete notify.master;
      else delete notify.disciple;
      // 推送双方关系变更（启用 notifyBoth 统一推送 AddShiFuInfo/AddTuDiInfo）。
      notifyBoth(ctx, masterId, discipleId);
      const respObj = {
        InfoType: infoType,
        RoleId: otherId,
        IsAccept: true,
        SentInfos: applyListObj(selfSh.sent.filter(function (r) { return num(r.infoType) === infoType; })),
        ReceivedInfos: applyListObj(selfSh.received.filter(function (r) { return num(r.infoType) === infoType; }))
      };
      const out = [C.build("SCHandleShiTuReceivedApplyResp", respObj)];
      // Push the fresh relation to the current role as an info update too.
      if (callerIsMaster) {
        out.push({ name: "SCShiTuInfoUpdateNotify", obj: { AddTuDiInfo: shiTuInfoObj(discipleSt) } });
      } else {
        out.push({ name: "SCShiTuInfoUpdateNotify", obj: { AddShiFuInfo: shiTuInfoObj(masterSt) } });
      }
      return out;
    }
    // reject: remove from both sides
    selfSh.received.splice(idx, 1);
    const otherIdx = findApply(otherSh.sent, infoType, selfId);
    if (otherIdx >= 0) otherSh.sent.splice(otherIdx, 1);
    if (otherId !== selfId) {
      C.mutateRole(otherId, function (ts) {
        const tsh = shituState(ts);
        const j = findApply(tsh.sent, infoType, selfId);
        if (j >= 0) tsh.sent.splice(j, 1);
      });
    }
    C.save(s);
    return [C.build("SCHandleShiTuReceivedApplyResp", {
      InfoType: infoType,
      RoleId: otherId,
      IsAccept: false,
      SentInfos: applyListObj(selfSh.sent.filter(function (r) { return num(r.infoType) === infoType; })),
      ReceivedInfos: applyListObj(selfSh.received.filter(function (r) { return num(r.infoType) === infoType; }))
    })];
  }

  function separate(ctx, body) {
    const s = store.get();
    const selfId = C.roleIdOf(s);
    const infoType = num(body && body.InfoType) === 2 ? 2 : 1;
    let targetId = num(body && body.RoleId);
    const selfSh = shituState(s);
    const now = Date.now();
    if (infoType === 1) {
      // 徒弟解除师父
      const masterId = num(selfSh.shifuId) || targetId;
      if (masterId > 0) {
        selfSh.shifuId = 0;
        selfSh.lastLeaveShiFuTime = now;
        const heldPending = selfSh.pendingGear;
        selfSh.pendingGear = null;
        C.mutateRole(masterId, function (ms) {
          const msh = shituState(ms);
          msh.tudiIds = msh.tudiIds.filter(function (id) { return num(id) !== selfId; });
          msh.lastLeaveTuDiTime = now;
          msh.lastLeaveShiFuTime = msh.lastLeaveShiFuTime || 0;
          if (msh.pendingGear &&
            (num(msh.pendingGear.targetRoleId) === selfId || num(msh.pendingGear.fromRoleId) === selfId)) {
            returnGear(ms, msh, msh.pendingGear);
            msh.pendingGear = null;
          } else if (heldPending && heldPending.gear) {
            returnGear(ms, msh, heldPending);
          }
        });
        C.save(s);
        pushUpdates(ctx, masterId, [{
          name: "SCShiTuInfoUpdateNotify",
          obj: { RemoveTuDiId: selfId, LastLeaveTuDiTime: now }
        }]);
      }
    } else {
      // 师父解除徒弟
      let tudiId = targetId;
      if (!tudiId) tudiId = selfSh.tudiIds.length ? num(selfSh.tudiIds[0]) : 0;
      if (tudiId > 0) {
        selfSh.tudiIds = selfSh.tudiIds.filter(function (id) { return num(id) !== tudiId; });
        selfSh.lastLeaveTuDiTime = now;
        if (selfSh.pendingGear && num(selfSh.pendingGear.targetRoleId) === tudiId) {
          returnGear(s, selfSh, selfSh.pendingGear);
          selfSh.pendingGear = null;
        }
        C.mutateRole(tudiId, function (ts) {
          const tsh = shituState(ts);
          if (num(tsh.shifuId) === selfId) tsh.shifuId = 0;
          tsh.lastLeaveShiFuTime = now;
          if (tsh.pendingGear && num(tsh.pendingGear.fromRoleId) === selfId) {
            // 未接受的传承装备退回给师父（当前存档）
            const pg = tsh.pendingGear;
            tsh.pendingGear = null;
            const victim = store.get();
            if (victim && victim.player) {
              // best-effort: 装备退回师父由下方 self 存档处理
            }
            // 把装备交回师父：通过回调外已保存的 selfSh.pendingGear
            selfSh._returnGear = pg.gear || null;
          }
        });
        if (selfSh._returnGear) {
          const g = selfSh._returnGear;
          delete selfSh._returnGear;
          returnGear(s, selfSh, { gear: g });
        }
        C.save(s);
        pushUpdates(ctx, tudiId, [{
          name: "SCShiTuInfoUpdateNotify",
          obj: { RemoveShifuId: selfId, LastLeaveShiFuTime: now }
        }]);
      }
    }
    return [C.build("SCShiTuSeparateResp", { InfoType: infoType })];
  }

  function returnGear(s, sh, gearRec) {
    if (!s || !sh || !gearRec || !gearRec.gear) return;
    if (!Array.isArray(s.gears)) s.gears = [];
    const g = Object.assign({}, gearRec.gear);
    const exists = s.gears.some(function (x) { return num(x.uid) === num(g.uid); });
    if (exists || !(num(g.uid) > 0)) {
      g.uid = s.gears.reduce(function (m, x) { return Math.max(m, num(x.uid)); }, 0) + 1;
    }
    s.gears.push(g);
    sh.givenStatus = 0;
    sh.gearCfgId = 0;
    sh.gearUniqueId = 0;
  }

  function gearById(s, uid) {
    const target = num(uid);
    if (!(target > 0)) return null;
    return (s.gears || []).find(function (g) { return num(g && g.uid) === target; }) || null;
  }

  function effectRowForBuff(lv) {
    const rows = C.table("shitu_tbshitueffect").filter(function (r) { return num(r && r.effect_id) === 2001; });
    if (!rows.length) return null;
    const sorted = rows.slice().sort(function (a, b) { return num(a.lv) - num(b.lv); });
    let pick = null;
    sorted.forEach(function (r) {
      if (num(r.lv) <= num(lv)) pick = r;
    });
    return pick;
  }

  function sameDay(ts) {
    if (!(num(ts) > 0)) return false;
    return C.todayKey(num(ts)) === C.todayKey(Date.now());
  }

  function pageInfoObj(s, sh) {
    let shifuInfo = null;
    if (num(sh.shifuId) > 0) {
      const masterEntry = C.findRoleEntry(num(sh.shifuId));
      shifuInfo = masterEntry && masterEntry.state
        ? shiTuInfoObj(masterEntry.state, { online: false })
        : shiTuInfoObj(null, { roleId: num(sh.shifuId) });
    }
    const tudiInfos = [];
    sh.tudiIds.forEach(function (id) {
      const entry = C.findRoleEntry(num(id));
      if (entry && entry.state) tudiInfos.push(shiTuInfoObj(entry.state, { online: false }));
      else tudiInfos.push(shiTuInfoObj(null, { roleId: num(id) }));
    });
    const obj = {
      TuDiInfo: tudiInfos,
      LastLeaveShiFuTime: num(sh.lastLeaveShiFuTime),
      LastLeaveTuDiTime: num(sh.lastLeaveTuDiTime),
      RewardedTasks: (sh.rewardedTasks || []).map(Number),
      SentStatus: num(sh.sentStatus),
      GivenStatus: num(sh.givenStatus),
      GearCfgId: sh.pendingGear ? num(sh.pendingGear.cfgId) : num(sh.gearCfgId),
      GetBuffTime: num(sh.getBuffTime),
      GiveBuffTime: num(sh.giveBuffTime),
      ShiTuRule: String(sh.ruleText || ""),
      LastRevokeTime: num(sh.lastRevokeTime),
      BaiShiStatus: num(sh.baiShiStatus),
      GuanDingFairyIds: (sh.guanDingFairyIds || []).map(Number)
    };
    if (shifuInfo) obj.ShiFuInfo = shifuInfo;
    return obj;
  }

  return {
    handlers: {
      CSShiTuPageInfoReq: function (ctx, body) {
        const s = store.get();
        const sh = shituState(s);
        return [C.build("SCShiTuPageInfoResp", pageInfoObj(s, sh))];
      },

      CSSendShiTuApplyReq: function (ctx, body) {
        return sendApply(ctx, body);
      },

      CSRevokeShiTuApplyReq: function (ctx, body) {
        return revokeApply(ctx, body);
      },

      CSGetShiTuSentAppliesReq: function (ctx, body) {
        const s = store.get();
        const infoType = num(body && body.InfoType) === 2 ? 2 : 1;
        const sh = shituState(s);
        const entries = sh.sent.filter(function (r) { return num(r && r.infoType) === infoType; });
        return [C.build("SCGetShiTuSentAppliesResp", { InfoType: infoType, Infos: applyListObj(entries) })];
      },

      CSGetShiTuReceivedAppliesReq: function (ctx, body) {
        const s = store.get();
        const infoType = num(body && body.InfoType) === 2 ? 2 : 1;
        const sh = shituState(s);
        const entries = sh.received.filter(function (r) { return num(r && r.infoType) === infoType; });
        return [C.build("SCGetShiTuReceivedAppliesResp", { InfoType: infoType, Infos: applyListObj(entries) })];
      },

      CSHandleShiTuReceivedApplyReq: function (ctx, body) {
        return handleReceivedApply(ctx, body);
      },

      CSShiTuSeparateReq: function (ctx, body) {
        return separate(ctx, body);
      },

      CSChangeShiMenTextReq: function (ctx, body) {
        const s = store.get();
        const sh = shituState(s);
        const c = constant();
        const maxLen = num(c.shimen_word_rule_limit, 50) || 50;
        const text = String((body && body.Text) || "").slice(0, maxLen);
        sh.ruleText = text;
        C.save(s);
        return [C.build("SCChangeShiMenTextResp", { Text: text })];
      },

      CSGetShiTuTaskRewardReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const sh = shituState(s);
        const taskId = num(body && body.TaskId);
        let tudiId = num(body && body.RoleId);
        if (!tudiId && sh.tudiIds.length) tudiId = num(sh.tudiIds[0]);
        const row = C.table("shitu_tbshitureward").find(function (r) { return num(r && r.id) === taskId; }) || null;
        const fail = function () {
          return [C.build("SCGetShiTuTaskRewardResp", { Items: [] })];
        };
        if (!row || !tudiId) return fail();
        if (sh.tudiIds.indexOf(tudiId) < 0) return fail();
        if (sh.rewardedTasks.indexOf(taskId) >= 0) return fail();
        const tudiEntry = C.findRoleEntry(tudiId);
        if (!tudiEntry || !tudiEntry.state) return fail();
        if (roleRealm(tudiEntry.state) < num(row.jingjie)) return fail();
        const items = C.grantItems(s, row.reward);
        if (!items.length) return fail();
        sh.rewardedTasks.push(taskId);
        C.save(s);
        const out = [C.build("SCGetShiTuTaskRewardResp", { Items: items })];
        C.pushItems(s, out);
        pushUpdates(ctx, tudiId, [{
          name: "SCShiTuInfoUpdateNotify",
          obj: { RewardedTasks: (sh.rewardedTasks || []).map(Number) }
        }]);
        return out;
      },

      CSShiFuGiveGearReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const sh = shituState(s);
        let tudiId = num(body && body.RoleId);
        if (!tudiId && sh.tudiIds.length) tudiId = num(sh.tudiIds[0]);
        const uid = num(body && body.UniqueId);
        const gear = gearById(s, uid);
        if (!gear || !tudiId || sh.tudiIds.indexOf(tudiId) < 0 || sh.pendingGear) {
          return [C.build("SCShiFuGiveGearResp", {})];
        }
        const gearClone = Object.assign({}, gear);
        s.gears = (s.gears || []).filter(function (g) { return num(g && g.uid) !== uid; });
        sh.givenStatus = 1;
        sh.gearCfgId = num(gear.cfgId);
        sh.gearUniqueId = uid;
        sh.pendingGear = {
          uniqueId: uid,
          cfgId: num(gear.cfgId),
          gear: gearClone,
          fromRoleId: selfId,
          targetRoleId: tudiId,
          ts: Date.now()
        };
        const ok = C.mutateRole(tudiId, function (ts) {
          const tsh = shituState(ts);
          tsh.pendingGear = {
            uniqueId: uid,
            cfgId: num(gear.cfgId),
            gear: gearClone,
            fromRoleId: selfId,
            ts: Date.now()
          };
        });
        if (!ok) {
          // 对方存档不存在则回滚
          s.gears.push(gearClone);
          sh.givenStatus = 0;
          sh.gearCfgId = 0;
          sh.gearUniqueId = 0;
          sh.pendingGear = null;
          C.save(s);
          return [C.build("SCShiFuGiveGearResp", {})];
        }
        C.save(s);
        pushUpdates(ctx, tudiId, [{
          name: "SCShiTuInfoUpdateNotify",
          obj: { GearCfgId: num(gear.cfgId), GivenStatus: 1 }
        }]);
        return [C.build("SCShiFuGiveGearResp", {})];
      },

      CSTuDiAcceptGearReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const sh = shituState(s);
        const accept = !!(body && body.IsAccept);
        const pg = sh.pendingGear;
        if (!pg) return [C.build("SCTuDiAcceptGearResp", { IsAccept: false })];
        sh.pendingGear = null;
        if (accept) {
          if (!Array.isArray(s.gears)) s.gears = [];
          const g = Object.assign({}, pg.gear || { cfgId: pg.cfgId });
          const exists = s.gears.some(function (x) { return num(x.uid) === num(g.uid); });
          if (exists || !(num(g.uid) > 0)) {
            g.uid = s.gears.reduce(function (m, x) { return Math.max(m, num(x.uid)); }, 0) + 1;
          }
          s.gears.push(g);
          sh.givenStatus = 2;
          sh.gearCfgId = 0;
          sh.gearUniqueId = 0;
          C.save(s);
          if (num(pg.fromRoleId) > 0) {
            C.mutateRole(num(pg.fromRoleId), function (ms) {
              const msh = shituState(ms);
              msh.pendingGear = null;
              msh.givenStatus = 2;
              msh.gearCfgId = 0;
              msh.gearUniqueId = 0;
            });
            pushUpdates(ctx, num(pg.fromRoleId), [{
              name: "SCShiTuInfoUpdateNotify",
              obj: { GivenStatus: 2, GearCfgId: 0 }
            }]);
          }
          return [C.build("SCTuDiAcceptGearResp", { IsAccept: true })];
        }
        // reject: give the gear back to the master
        sh.givenStatus = 0;
        sh.gearCfgId = 0;
        sh.gearUniqueId = 0;
        C.save(s);
        if (num(pg.fromRoleId) > 0) {
          C.mutateRole(num(pg.fromRoleId), function (ms) {
            const msh = shituState(ms);
            if (msh.pendingGear && num(msh.pendingGear.uniqueId) === num(pg.uniqueId)) msh.pendingGear = null;
            returnGear(ms, msh, pg);
          });
          pushUpdates(ctx, num(pg.fromRoleId), [{
            name: "SCShiTuInfoUpdateNotify",
            obj: { GivenStatus: 0, GearCfgId: 0 }
          }]);
        }
        return [C.build("SCTuDiAcceptGearResp", { IsAccept: false })];
      },

      CSShiFuGiveBuffReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const sh = shituState(s);
        let tudiId = num(body && body.RoleId);
        if (!tudiId && sh.tudiIds.length) tudiId = num(sh.tudiIds[0]);
        if (!tudiId || sh.tudiIds.indexOf(tudiId) < 0) {
          return [C.build("SCShiFuGiveBuffResp", { Items: [], CfgId: 0, InfoType: 1 })];
        }
        if (sameDay(sh.giveBuffTime)) {
          return [C.build("SCShiFuGiveBuffResp", { Items: [], CfgId: 0, InfoType: 1 })];
        }
        // 灌顶档位按师父境界（shitu_tbshitueffect.lv = 角色境界）选择。
        const row = effectRowForBuff(roleRealm(s));
        if (!row) return [C.build("SCShiFuGiveBuffResp", { Items: [], CfgId: 0, InfoType: 1 })];
        const now = Date.now();
        const expireMs = now + 24 * 3600 * 1000;
        const buffRecord = {
          buffId: num(row.effect_id),
          cfgId: num(row.id),
          lv: num(row.lv),
          source: "shitu",
          fromRoleId: selfId,
          attrs: Array.isArray(row.func_attr) ? row.func_attr : [],
          startTime: now,
          expireTime: expireMs
        };
        sh.giveBuffTime = now;
        sh.giveBuffTargetId = tudiId;
        const ok = C.mutateRole(tudiId, function (ts) {
          const tsh = shituState(ts);
          tsh.getBuffTime = now;
          tsh.activeBuff = Object.assign({}, buffRecord);
          if (!Array.isArray(ts.buffs)) ts.buffs = [];
          ts.buffs = ts.buffs.filter(function (b) { return !(b && b.source === "shitu"); });
          ts.buffs.push(Object.assign({}, buffRecord));
        });
        if (!ok) {
          sh.giveBuffTime = 0;
          delete sh.giveBuffTargetId;
          return [C.build("SCShiFuGiveBuffResp", { Items: [], CfgId: 0, InfoType: 1 })];
        }
        C.save(s);
        pushUpdates(ctx, tudiId, [{
          name: "SCShiFuGiveBuffResp",
          obj: { Items: [], CfgId: num(row.id), InfoType: 2 }
        }, {
          name: "SCShiTuInfoUpdateNotify",
          obj: { GetBuffTime: now }
        }]);
        return [C.build("SCShiFuGiveBuffResp", { Items: [], CfgId: num(row.id), InfoType: 1 })];
      },

      CSQueryShiTuCoordsReq: function (ctx, body) {
        const ids = [num(body && body.ShiFuId), num(body && body.TuDiId)].filter(function (id) { return id > 0; });
        const coords = {};
        ids.forEach(function (id) {
          const entry = C.findRoleEntry(id);
          const slg = entry && entry.state && entry.state.slg ? entry.state.slg : null;
          coords[String(id)] = {
            X: slg ? num(slg.x, 15) : 15,
            Y: slg ? num(slg.y, 15) : 15
          };
        });
        return [C.build("SCQueryShiTuCoordsResp", { Coords: coords })];
      },

      CSChangeCanBaiShiReq: function (ctx, body) {
        const s = store.get();
        const sh = shituState(s);
        const rawStatus = num(body && body.BaiShiStatus);
        const status = (rawStatus === 0 || rawStatus === 1 || rawStatus === 2)
          ? ((rawStatus === 0 && body && body.CanBaiShi !== undefined) ? (body.CanBaiShi ? 1 : 0) : rawStatus)
          : (body && body.CanBaiShi ? 1 : 0);
        sh.baiShiStatus = status;
        C.save(s);
        const out = [
          C.build("SCChangeCanBaiShiResp", { CanBaiShi: status === 1 }),
          // 客户端 ShiTuData.HandleDataChanged 只从 SCShiTuInfoUpdateNotify 刷新 BaiShiStatus。
          C.build("SCShiTuInfoUpdateNotify", {
            BaiShiStatus: status,
            GuanDingFairyIds: (sh.guanDingFairyIds || []).map(Number)
          })
        ];
        // 客户端通知分支仅在 BaiShiStatus>0 时更新；切回 0 时补发全量 PageInfo。
        if (status === 0) out.push(C.build("SCShiTuPageInfoResp", pageInfoObj(s, sh)));
        return out;
      },

      CSCheckShiTuApplyReq: function (ctx, body) {
        const tuDiId = num(body && body.TuDiId);
        const entry = C.findRoleEntry(tuDiId);
        const info = entry && entry.state
          ? shiTuInfoObj(entry.state, { online: false })
          : shiTuInfoObj(null, { roleId: tuDiId });
        return [C.build("SCCheckShiTuApplyResp", { TuDiInfo: info })];
      },

      CSChangeGuanDingFairiesReq: function (ctx, body) {
        const s = store.get();
        const sh = shituState(s);
        const raw = Array.isArray(body && body.GuanDingFairyIds) ? body.GuanDingFairyIds : [];
        // 冠顶仙友必须为当前角色真实拥有的仙友。
        const owned = new Set((Array.isArray(s.fairies) ? s.fairies : []).map(function (f) {
          return num(f && f.cfgId);
        }).filter(function (n) { return n > 0; }));
        const out = [];
        raw.forEach(function (id) {
          const n = num(id);
          if (n > 0 && owned.has(n) && out.indexOf(n) < 0 && out.length < 10) out.push(n);
        });
        sh.guanDingFairyIds = out;
        C.save(s);
        return [C.build("SCChangeGuanDingFairiesResp", {})];
      }
    },
    responseNames: {
      CSShiTuPageInfoReq: "SCShiTuPageInfoResp",
      CSSendShiTuApplyReq: "SCSendShiTuApplyResp",
      CSRevokeShiTuApplyReq: "SCRevokeShiTuApplyResp",
      CSGetShiTuSentAppliesReq: "SCGetShiTuSentAppliesResp",
      CSGetShiTuReceivedAppliesReq: "SCGetShiTuReceivedAppliesResp",
      CSHandleShiTuReceivedApplyReq: "SCHandleShiTuReceivedApplyResp",
      CSShiTuSeparateReq: "SCShiTuSeparateResp",
      CSChangeShiMenTextReq: "SCChangeShiMenTextResp",
      CSGetShiTuTaskRewardReq: "SCGetShiTuTaskRewardResp",
      CSShiFuGiveGearReq: "SCShiFuGiveGearResp",
      CSTuDiAcceptGearReq: "SCTuDiAcceptGearResp",
      CSShiFuGiveBuffReq: "SCShiFuGiveBuffResp",
      CSQueryShiTuCoordsReq: "SCQueryShiTuCoordsResp",
      CSChangeCanBaiShiReq: "SCChangeCanBaiShiResp",
      CSCheckShiTuApplyReq: "SCCheckShiTuApplyResp",
      CSChangeGuanDingFairiesReq: "SCChangeGuanDingFairiesResp"
    },
    loginPushes: function (s) {
      try {
        if (!s || !s.player) return [];
        const sh = shituState(s);
        const hasRelation = num(sh.shifuId) > 0 || (sh.tudiIds && sh.tudiIds.length > 0);
        const hasPending = (sh.received && sh.received.length > 0) || (sh.sent && sh.sent.length > 0);
        if (!hasRelation && !hasPending) return [];
        return [C.build("SCShiTuPageInfoResp", pageInfoObj(s, sh))];
      } catch (e) {
        console.warn("[social_shitu] loginPushes failed:", e && e.message);
        return [];
      }
    }
  };
};
