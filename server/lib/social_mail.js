"use strict";
/*
 * 邮件扩展：Mail2 查询/已读/删除/领附件，旧邮件已读/删除/领附件，
 * NX 邮件分享/他人邮件/战报按标记查询、公告投票、客户端标记。
 * 所有操作直接读写角色存档 s.mails，并回推 NX 红点计数与物品列表。
 */

module.exports = function createMailHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function mails(s) {
    if (!Array.isArray(s.mails)) s.mails = [];
    return s.mails;
  }

  function alive(s) {
    return mails(s).filter(function (m) { return m && !m.delStatus; });
  }

  function mailMatchesType(m, mail2Type) {
    const type = num(mail2Type);
    if (!type) return true;
    if (num(m.channel) === type) return true;
    if (num(m.mailType) === type) return true;
    return false;
  }

  function validContentArgs(raw) {
    if (raw === undefined || raw === null || raw === "") return "{}";
    if (typeof raw === "object") {
      try { return JSON.stringify(raw); } catch (e) { return "{}"; }
    }
    const str = String(raw);
    try { JSON.parse(str); return str; } catch (e) { return "{}"; }
  }

  function attachmentsMapFor(m) {
    const out = {};
    const att = m && m.attachments && typeof m.attachments === "object" ? m.attachments : {};
    Object.keys(att).forEach(function (k) {
      const id = num(k);
      const cnt = num(att[k]);
      if (id > 0 && cnt > 0) out[String(id)] = cnt;
    });
    return out;
  }

  function mailInfoStruct(m) {
    return {
      MailId: num(m.mailUid || m.mailId),
      MailType: num(m.mailType),
      SenderId: num(m.senderId),
      SenderName: m.senderName || "",
      Status: m.attachStatus ? 2 : (m.readStatus ? 1 : 0),
      Title: m.title || "",
      Content: m.content || "",
      Attachments: attachmentsMapFor(m),
      CreateTime: num(m.createTime),
      ExpireTime: num(m.expireTime),
      ContentArgs: validContentArgs(m.contentArgs),
      CfgId: num(m.cfgId || m.mailId),
      ClientFlag: num(m.clientFlag)
    };
  }

  function mailNxInfo(m) {
    const base = typeof api.mailNxObj === "function" ? api.mailNxObj(m) : {};
    const out = Object.assign({}, base, {
      MailUId: num(m.mailUid),
      MailChannel: num(m.channel, 3) || 3,
      SenderId: num(m.senderId),
      SenderName: m.senderName || "",
      ReadStatus: num(m.readStatus),
      AttachStatus: num(m.attachStatus),
      DelStatus: num(m.delStatus),
      Title: m.title || "",
      Content: m.content || "",
      Attachments: attachmentsMapFor(m),
      CreateTimeMs: num(m.createTime),
      ExpireTimeMs: num(m.expireTime),
      ContentArgs: validContentArgs(m.contentArgs),
      CfgId: num(m.cfgId || m.mailId),
      IsShared: !!m.shared,
      IsFavorite: !!m.favorite
    });
    const b64 = m.complexLoadBase64 || m.sharedDataBase64;
    if (b64) {
      try { out.ComplextLoadBytes = Buffer.from(String(b64), "base64"); } catch (e) { out.ComplextLoadBytes = Buffer.alloc(0); }
    } else {
      out.ComplextLoadBytes = Buffer.alloc(0);
    }
    return out;
  }

  function mailNxNotify(s) {
    if (typeof api.mailNxNotifyObj === "function") {
      try { return api.mailNxNotifyObj(s); } catch (e) {}
    }
    const notRead = {}, notTake = {}, total = {};
    [0, 1, 2, 3, 4].forEach(function (ch) { notRead[ch] = 0; notTake[ch] = 0; total[ch] = 0; });
    alive(s).forEach(function (m) {
      const ch = num(m.channel, 1) || 1;
      total[ch] = (total[ch] || 0) + 1;
      if (!m.readStatus) notRead[ch] = (notRead[ch] || 0) + 1;
      if (!m.attachStatus && Object.keys(attachmentsMapFor(m)).length > 0) notTake[ch] = (notTake[ch] || 0) + 1;
    });
    return { NotReadMailCnt: notRead, NotTakeMailCnt: notTake, TotalMailCnt: total };
  }

  function findMailById(s, id) {
    const target = num(id);
    if (!(target > 0)) return null;
    return mails(s).find(function (m) {
      return num(m.mailUid) === target || num(m.mailId) === target;
    }) || null;
  }

  function notifyPush(out, s) {
    out.push({ name: "SCMailNxNotify", obj: mailNxNotify(s) });
  }

  function mailListResp(s) {
    return {
      name: "SCMailListResp",
      obj: {
        RoleId: C.roleIdOf(s),
        Mails: alive(s).map(mailInfoStruct)
      }
    };
  }

  function claimAttachments(s, m) {
    if (!m || m.attachStatus) return [];
    const att = attachmentsMapFor(m);
    const granted = [];
    Object.keys(att).forEach(function (k) {
      const itemId = num(k);
      const count = num(att[k]);
      if (itemId > 0 && count > 0) {
        C.addItemRaw(s, itemId, count);
        granted.push({ ItemId: itemId, ItemNum: count });
      }
    });
    m.attachStatus = 1;
    m.readStatus = 1;
    return granted;
  }

  function barrenRecordPayload(s) {
    const pve = s && s.pve && typeof s.pve === "object" ? s.pve : {};
    const bz = pve.barrenZoneWar && typeof pve.barrenZoneWar === "object" ? pve.barrenZoneWar : {};
    const combat = Math.max(1, Math.round(num(api.playerCombatScore ? api.playerCombatScore(s) : 1)));
    return {
      RegionId: num(bz.selectRegionId) || 1,
      MetaId: 100,
      ArmyId: 1,
      Round: 1,
      Score: combat,
      Rewards: [],
      EventInfos: Array.isArray(bz.personalEvents) ? bz.personalEvents.slice(-20) : [],
      ShareId: C.roleIdOf(s)
    };
  }

  function encodeBarrenRecord(s) {
    try {
      const buf = C.proto.encodeMessage("SCBarrenZoneWarPersonalEventRecordResp", barrenRecordPayload(s));
      return buf.toString("base64");
    } catch (e) {
      return "";
    }
  }

  function findNoticeMail(s, mailId) {
    return findMailById(s, mailId);
  }

  function noticeVotes(m) {
    if (!m.noticeVotes || typeof m.noticeVotes !== "object") m.noticeVotes = { up: 0, down: 0, byRole: {} };
    if (!m.noticeVotes.byRole || typeof m.noticeVotes.byRole !== "object") m.noticeVotes.byRole = {};
    return m.noticeVotes;
  }

  return {
    handlers: {
      // ---------- Mail2（新邮件系统分支） ----------
      CSMail2QueryMailIds: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.Mail2Type);
        const ids = alive(s).filter(function (m) { return mailMatchesType(m, type); })
          .sort(function (a, b) { return num(b.createTime) - num(a.createTime) || num(b.mailUid) - num(a.mailUid); })
          .map(function (m) { return num(m.mailUid); });
        return [C.build("SCMail2QueryMailIds", { Mail2Type: type, MailIds: ids })];
      },

      CSMail2QueryMailContent: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.Mail2Type);
        const wanted = Array.isArray(body && body.MailIds) ? body.MailIds.map(Number) : [];
        let list = alive(s).filter(function (m) { return mailMatchesType(m, type); });
        if (wanted.length) list = list.filter(function (m) { return wanted.indexOf(num(m.mailUid)) >= 0; });
        list.sort(function (a, b) { return num(b.createTime) - num(a.createTime) || num(b.mailUid) - num(a.mailUid); });
        return [C.build("SCMail2QueryMailContent", {
          Mail2Type: type,
          MailIds: list.map(function (m) { return num(m.mailUid); }),
          Mails: list.map(mailInfoStruct)
        })];
      },

      CSMail2ReadReq: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.Mail2Type);
        const oneKey = !!(body && body.IsOneKey);
        const ids = Array.isArray(body && body.OpMailIds) ? body.OpMailIds.map(Number) : [];
        if (!oneKey && !ids.length) {
          return [C.build("SCMail2OperateResp", {
            IsOneKey: false,
            Mail2Type: type,
            OpRespMailIds: [],
            QueryMailIds: [],
            QueryMails: []
          }), mailListResp(s), { name: "SCMailNxNotify", obj: mailNxNotify(s) }];
        }
        const changed = [];
        alive(s).forEach(function (m) {
          if (!mailMatchesType(m, type)) return;
          if (!oneKey && ids.indexOf(num(m.mailUid)) < 0) return;
          if (!m.readStatus) changed.push(num(m.mailUid));
          m.readStatus = 1;
        });
        C.save(s);
        const out = [C.build("SCMail2OperateResp", {
          IsOneKey: oneKey,
          Mail2Type: type,
          OpRespMailIds: changed,
          QueryMailIds: [],
          QueryMails: []
        }), mailListResp(s)];
        notifyPush(out, s);
        return out;
      },

      CSMail2DeleteReq: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.Mail2Type);
        const oneKey = !!(body && body.IsOneKey);
        const ids = Array.isArray(body && body.OpMailIds) ? body.OpMailIds.map(Number) : [];
        if (!oneKey && !ids.length) {
          return [C.build("SCMail2OperateResp", {
            IsOneKey: false,
            Mail2Type: type,
            OpRespMailIds: [],
            QueryMailIds: [],
            QueryMails: []
          }), mailListResp(s), { name: "SCMailNxNotify", obj: mailNxNotify(s) }];
        }
        const deleted = [];
        alive(s).forEach(function (m) {
          if (!mailMatchesType(m, type)) return;
          if (!oneKey && ids.indexOf(num(m.mailUid)) < 0) return;
          // 未领取附件不可直接删除
          if (!m.attachStatus && Object.keys(attachmentsMapFor(m)).length > 0) return;
          m.delStatus = 1;
          deleted.push(num(m.mailUid));
        });
        C.save(s);
        const out = [C.build("SCMail2OperateResp", {
          IsOneKey: oneKey,
          Mail2Type: type,
          OpRespMailIds: deleted,
          QueryMailIds: [],
          QueryMails: []
        }), mailListResp(s)];
        notifyPush(out, s);
        return out;
      },

      CSMail2TakeAttachReq: function (ctx, body) {
        const s = store.get();
        const type = num(body && body.Mail2Type);
        const oneKey = !!(body && body.IsOneKey);
        const ids = Array.isArray(body && body.OpMailIds) ? body.OpMailIds.map(Number) : [];
        if (!oneKey && !ids.length) {
          const emptyOut = [C.build("SCMail2OperateResp", {
            IsOneKey: false,
            Mail2Type: type,
            OpRespMailIds: [],
            QueryMailIds: [],
            QueryMails: []
          })];
          notifyPush(emptyOut, s);
          return emptyOut;
        }
        const taken = [];
        const mailsProcessed = [];
        alive(s).forEach(function (m) {
          if (!mailMatchesType(m, type)) return;
          if (!oneKey && ids.indexOf(num(m.mailUid)) < 0) return;
          if (m.attachStatus) return;
          const granted = claimAttachments(s, m);
          if (granted.length || Object.keys(attachmentsMapFor(m)).length === 0) {
            // Empty-attachment mail is still marked as read/processed by one-key.
            m.attachStatus = 1;
            m.readStatus = 1;
          }
          taken.push(num(m.mailUid));
          mailsProcessed.push(mailInfoStruct(m));
        });
        C.save(s);
        const out = [C.build("SCMail2OperateResp", {
          IsOneKey: oneKey,
          Mail2Type: type,
          OpRespMailIds: taken,
          QueryMailIds: [],
          QueryMails: mailsProcessed
        })];
        C.pushItems(s, out);
        notifyPush(out, s);
        return out;
      },

      // ---------- 旧版邮件分支 ----------
      CSReceiveMailAttachmentReq: function (ctx, body) {
        const s = store.get();
        const ids = Array.isArray(body && body.MailIds) ? body.MailIds.map(Number) : [];
        const autoDelete = !!(body && body.AutoDelete);
        if (!ids.length) {
          const emptyOut = [C.build("SCReceiveMailAttachmentResp", { RoleId: num(s.player && s.player.roleId), Mails: [] }), mailListResp(s)];
          notifyPush(emptyOut, s);
          return emptyOut;
        }
        const updated = [];
        const anyClaimed = [];
        alive(s).forEach(function (m) {
          const uid = num(m.mailUid);
          if (ids.indexOf(uid) < 0) return;
          const granted = claimAttachments(s, m);
          if (granted.length) anyClaimed.push(uid);
          if (autoDelete) m.delStatus = 1;
          updated.push(mailInfoStruct(m));
        });
        C.save(s);
        const out = [C.build("SCReceiveMailAttachmentResp", {
          RoleId: num(s.player && s.player.roleId),
          Mails: updated
        }), mailListResp(s)];
        if (anyClaimed.length) C.pushItems(s, out);
        notifyPush(out, s);
        return out;
      },

      CSMailDeleteReq: function (ctx, body) {
        const s = store.get();
        const ids = Array.isArray(body && body.MailIds) ? body.MailIds.map(Number) : [];
        if (!ids.length) {
          const emptyOut = [C.build("SCMailDeleteResp", { RoleId: num(s.player && s.player.roleId), MailIds: [] }), mailListResp(s)];
          notifyPush(emptyOut, s);
          return emptyOut;
        }
        const deleted = [];
        alive(s).forEach(function (m) {
          const uid = num(m.mailUid);
          if (ids.indexOf(uid) < 0) return;
          if (!m.attachStatus && Object.keys(attachmentsMapFor(m)).length > 0) return;
          m.delStatus = 1;
          deleted.push(uid);
        });
        C.save(s);
        const out = [C.build("SCMailDeleteResp", {
          RoleId: num(s.player && s.player.roleId),
          MailIds: deleted
        }), mailListResp(s)];
        notifyPush(out, s);
        return out;
      },

      CSMailReadReq: function (ctx, body) {
        const s = store.get();
        const ids = Array.isArray(body && body.MailIds) ? body.MailIds.map(Number) : [];
        if (!ids.length) {
          const emptyOut = [C.build("SCMailReadResp", { RoleId: num(s.player && s.player.roleId), MailIds: [] }), mailListResp(s)];
          notifyPush(emptyOut, s);
          return emptyOut;
        }
        const read = [];
        alive(s).forEach(function (m) {
          const uid = num(m.mailUid);
          if (ids.indexOf(uid) < 0) return;
          if (!m.readStatus) read.push(uid);
          m.readStatus = 1;
        });
        C.save(s);
        const out = [C.build("SCMailReadResp", {
          RoleId: num(s.player && s.player.roleId),
          MailIds: read
        }), mailListResp(s)];
        notifyPush(out, s);
        return out;
      },

      CSSetMailClientFlagReq: function (ctx, body) {
        const s = store.get();
        const flags = body && body.MailFlags && typeof body.MailFlags === "object" ? body.MailFlags : {};
        if (!s.mailClientFlags || typeof s.mailClientFlags !== "object") s.mailClientFlags = {};
        const keys = Object.keys(flags).map(Number).filter(function (k) { return k > 0; });
        keys.forEach(function (k) {
          const flag = num(flags[String(k)]);
          s.mailClientFlags[String(k)] = flag;
          alive(s).forEach(function (m) {
            if (num(m.cfgId) === k || num(m.mailId) === k || num(m.mailUid) === k) {
              m.clientFlag = flag;
            }
          });
        });
        C.save(s);
        return [C.build("SCSetMailClientFlagResp", {
          RoleId: C.roleIdOf(s),
          Mails: alive(s).map(mailInfoStruct)
        })];
      },

      // ---------- NX 邮件扩展 ----------
      CSMailNxShareMail: function (ctx, body) {
        const s = store.get();
        const ids = Array.isArray(body && body.ShareMailUids) ? body.ShareMailUids.map(Number) : [];
        const dataB64 = encodeBarrenRecord(s);
        alive(s).forEach(function (m) {
          if (ids.indexOf(num(m.mailUid)) < 0) return;
          m.shared = true;
          if (dataB64 && !m.complexLoadBase64) m.complexLoadBase64 = dataB64;
        });
        C.save(s);
        return [C.build("SCMailNxShareMail", {})];
      },

      CSMailNxQueryOtherMail: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const queryRoleId = num(body && body.QueryRoleId);
        const uids = Array.isArray(body && body.QueryMailUids) ? body.QueryMailUids.map(Number) : [];
        let targetSt = s;
        if (queryRoleId > 0 && queryRoleId !== selfId) {
          targetSt = C.findRoleState(queryRoleId);
        }
        if (!targetSt) {
          return [C.build("SCMailNxQueryOtherMail", { Mails: [], QueryRoleId: queryRoleId })];
        }
        const list = [];
        uids.forEach(function (uid) {
          const m = mails(targetSt).find(function (x) { return num(x.mailUid) === uid && !x.delStatus; });
          if (!m) return;
          if (!m.shared && queryRoleId !== selfId && queryRoleId !== 0) return;
          // 纯只读查询：不修改对端邮件对象，按需在本地生成分享数据。
          const info = mailNxInfo(m);
          if ((!info.ComplextLoadBytes || !info.ComplextLoadBytes.length) && m.shared) {
            const b64 = encodeBarrenRecord(targetSt);
            if (b64) info.ComplextLoadBytes = Buffer.from(b64, "base64");
          }
          list.push(info);
        });
        return [C.build("SCMailNxQueryOtherMail", { Mails: list, QueryRoleId: queryRoleId })];
      },

      CSMailNxQueryWarReportByFlags: function (ctx, body) {
        const s = store.get();
        const subtype = num(body && body.SubType);
        const mailCfgRows = C.table("mail_tbmail");
        const cfgById = new Map();
        mailCfgRows.forEach(function (r) { cfgById.set(num(r.id), r); });
        const result = [];
        alive(s).forEach(function (m) {
          // 战报频道为 channel 3（mailType 3）。
          if (num(m.channel) !== 3 && num(m.mailType) !== 3) return;
          if (subtype > 0) {
            const cfg = cfgById.get(num(m.cfgId || m.mailId));
            const subs = cfg && Array.isArray(cfg.subType) ? cfg.subType.map(Number) : [];
            if (subs.length && subs.indexOf(subtype) < 0) return;
          }
          result.push(m);
        });
        result.sort(function (a, b) { return num(b.createTime) - num(a.createTime) || num(b.mailUid) - num(a.mailUid); });
        const map = {};
        const cfgIds = [];
        result.forEach(function (m) {
          map[String(num(m.mailUid))] = mailNxInfo(m);
          const cfgId = num(m.cfgId || m.mailId);
          if (cfgId > 0 && cfgIds.indexOf(cfgId) < 0) cfgIds.push(cfgId);
        });
        return [C.build("SCMailNxQueryWarReportByFlagsResp", {
          SubType: subtype,
          MailIds: result.map(function (m) { return num(m.mailUid); }),
          Mails: map,
          MailCfgIds: cfgIds
        })];
      },

      CSMailNoticeVoteReq: function (ctx, body) {
        const s = store.get();
        const mailId = num(body && body.MailId);
        const voteType = num(body && body.VoteType);
        const selfId = C.roleIdOf(s);
        const m = findNoticeMail(s, mailId);
        const fail = function () {
          return [C.build("SCMailNoticeVoteResp", { MailId: mailId, UpvoteCount: 0, DownvoteCount: 0, Voted: 0 })];
        };
        if (!m) return fail();
        const votes = noticeVotes(m);
        const roleKey = String(selfId);
        const existing = num(votes.byRole[roleKey]);
        let voted = existing;
        if ((voteType === 1 || voteType === 2) && !existing) {
          votes.byRole[roleKey] = voteType;
          voted = voteType;
          if (voteType === 1) votes.up = num(votes.up) + 1;
          else votes.down = num(votes.down) + 1;
        }
        C.save(s);
        return [C.build("SCMailNoticeVoteResp", {
          MailId: mailId,
          UpvoteCount: num(votes.up),
          DownvoteCount: num(votes.down),
          Voted: voted
        })];
      }
    },
    responseNames: {
      CSMail2QueryMailIds: "SCMail2QueryMailIds",
      CSMail2QueryMailContent: "SCMail2QueryMailContent",
      CSMail2ReadReq: "SCMail2OperateResp",
      CSMail2DeleteReq: "SCMail2OperateResp",
      CSMail2TakeAttachReq: "SCMail2OperateResp",
      CSReceiveMailAttachmentReq: "SCReceiveMailAttachmentResp",
      CSMailDeleteReq: "SCMailDeleteResp",
      CSMailReadReq: "SCMailReadResp",
      CSSetMailClientFlagReq: "SCSetMailClientFlagResp",
      CSMailNxShareMail: "SCMailNxShareMail",
      CSMailNxQueryOtherMail: "SCMailNxQueryOtherMail",
      CSMailNxQueryWarReportByFlags: "SCMailNxQueryWarReportByFlagsResp",
      CSMailNoticeVoteReq: "SCMailNoticeVoteResp"
    }
  };
};
