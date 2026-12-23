"use strict";
/*
 * Local chat (IM) protocol schema.
 *
 * The game's chat SDK embeds a static protobuf schema (ChatPB) inside the
 * engine bundle. It was extracted verbatim from the client
 * (web/subpackages/engine/game.js) into im_proto_module.js and is loaded here
 * with a tiny CommonJS adapter so the local chat server can speak the exact
 * same wire format (NetMsg { msgId, msgData, reqId, commonTrace }).
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const minimal = require("protobufjs/minimal.js");

let cached = null;

function load() {
  if (cached) return cached;
  const minimalDefault = Object.assign({}, minimal, { default: minimal });
  const src = fs.readFileSync(path.join(__dirname, "im_proto_module.js"), "utf8");
  const exported = {};
  const System = {
    register: function (name, deps, factory) {
      const exp = function (key, val) { exported[key] = val; return val; };
      const res = factory(exp);
      (res.setters || []).forEach(function (setter, idx) {
        try {
          const dep = deps[idx] || "";
          setter(dep.indexOf("minimal") >= 0 ? minimalDefault : {});
        } catch (e) { /* optional dependency */ }
      });
      res.execute();
    }
  };
  vm.runInNewContext(src, {
    System: System,
    console: console,
    // Babel's typeof helper is referenced by the generated map decoders.
    e: function (x) { return typeof x; }
  });
  cached = { pb: exported.protobuf, minimal: minimal };
  return cached;
}

function pb() {
  return load().pb;
}

function encodeNet(msgId, data, reqId) {
  const P = pb();
  const Type = P[msgId];
  if (!Type) throw new Error("unknown chat message type: " + msgId);
  const msgData = Type.encode(Type.create(data || {})).finish();
  const net = P.NetMsg.create({
    msgId: msgId,
    msgData: msgData,
    reqId: reqId || 0
  });
  return Buffer.from(P.NetMsg.encode(net).finish());
}

function decodeNet(buf) {
  const P = pb();
  const net = P.NetMsg.decode(new Uint8Array(buf));
  const msgId = net.msgId;
  const Type = P[msgId];
  let data = null;
  let decodeError = null;
  if (Type) {
    try {
      data = Type.toObject ? Type.toObject(Type.decode(net.msgData), { longs: Number, enums: Number, bytes: Buffer, defaults: true, arrays: true, objects: true })
        : Type.decode(net.msgData);
    } catch (e) {
      decodeError = e.message;
    }
  }
  return {
    msgId: msgId,
    data: data || {},
    reqId: Number(net.reqId) || 0,
    decodeError: decodeError,
    hasType: !!Type
  };
}

module.exports = {
  pb: pb,
  encodeNet: encodeNet,
  decodeNet: decodeNet
};
