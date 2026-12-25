"use strict";
/* Load the generated protobuf schema and the message-id registry. */

const fs = require("fs");
const protobuf = require("protobufjs");
const paths = require("./paths");

const PROTO_PATH = paths.PROTO_PATH;
const REGISTRY_PATH = paths.REGISTRY_PATH;

const root = protobuf.loadSync(PROTO_PATH);
const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));

const byId = registry.byId;     // { "13597": "CSLogin", ... }
const byName = registry.byName; // { "CSLogin": 13597, ... }

const typeCache = new Map();
function typeByName(name) {
  if (typeCache.has(name)) return typeCache.get(name);
  let t = null;
  try {
    t = root.lookupType("pb." + name);
  } catch (e) {
    t = null;
  }
  typeCache.set(name, t);
  return t;
}

function nameById(id) {
  return byId[String(id)] || null;
}
function idByName(name) {
  const v = byName[name];
  return v === undefined ? null : v;
}

function encodeMessage(name, obj) {
  const t = typeByName(name);
  if (!t) throw new Error("unknown message type: " + name);
  const msg = t.create(obj || {});
  return Buffer.from(t.encode(msg).finish());
}

function decodeMessage(name, buf) {
  const t = typeByName(name);
  if (!t) throw new Error("unknown message type: " + name);
  const msg = t.decode(buf);
  return t.toObject(msg, {
    longs: Number,
    enums: Number,
    bytes: Buffer,
    defaults: true,
    arrays: true,
    objects: true
  });
}

module.exports = {
  root,
  byId,
  byName,
  typeByName,
  nameById,
  idByName,
  encodeMessage,
  decodeMessage
};
