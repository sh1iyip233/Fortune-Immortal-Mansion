"use strict";
/*
 * 云游（服务端脚本驱动的活动协议）。
 *
 * 客户端收到 SCActivityYunYouInfoNotify{payload} 后会执行 payload 脚本，
 * 脚本通常再发送 CSActivityYunYouFinishReq 回报完成。这里显式落档完成
 * 次数与最近 payload，并回一条空 payload 的通知（客户端 `if (e.payload)` 会
 * 安全忽略），避免落入无响应映射的兜底分支。
 */

const MAX_HISTORY = 20;

function createYunYou(api, C) {
  function yunYouState(s) {
    if (!s.yunyou || typeof s.yunyou !== "object") s.yunyou = {};
    const st = s.yunyou;
    if (!Number.isFinite(Number(st.finishCount))) st.finishCount = 0;
    if (typeof st.lastPayload !== "string") st.lastPayload = "";
    if (!Array.isArray(st.history)) st.history = [];
    return st;
  }

  const handlers = {
    CSActivityYunYouFinishReq: function (ctx, body) {
      const s = api.store.get();
      const st = yunYouState(s);
      const payload = typeof (body && body.payload) === "string" ? body.payload : String((body && body.payload) || "");
      let parsed = null;
      try { parsed = payload ? JSON.parse(payload) : null; } catch (e) { parsed = null; }
      st.finishCount = (Number(st.finishCount) || 0) + 1;
      st.lastPayload = payload.slice(0, 1024);
      st.lastParsed = parsed && typeof parsed === "object" ? parsed : null;
      st.updatedAt = Date.now();
      st.history.push({
        time: st.updatedAt,
        payload: st.lastPayload,
        length: payload.length
      });
      if (st.history.length > MAX_HISTORY) st.history = st.history.slice(-MAX_HISTORY);
      api.store.save();
      return [{
        name: "SCActivityYunYouInfoNotify",
        obj: { payload: "" }
      }];
    }
  };

  return {
    handlers: handlers,
    responseNames: {
      CSActivityYunYouFinishReq: "SCActivityYunYouInfoNotify"
    }
  };
}

module.exports = createYunYou;
