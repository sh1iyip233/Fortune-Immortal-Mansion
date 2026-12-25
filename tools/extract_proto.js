#!/usr/bin/env node
/* Extract protobuf schema + msg-id registry from the centralized protos.js module. */
"use strict";
const fs = require("fs");
const path = require("path");

const SRC = path.resolve(__dirname, "..", "unpacked/_subpackages_main_game_/subpackages/main_game/game.js");
const OUT = path.resolve(__dirname, "..", "proto");

const text = fs.readFileSync(SRC, "utf8");

const byId = {};
const byName = {};
for (const m of text.matchAll(/e\.set\((\d+),pb\.([A-Za-z0-9_$]+)\)/g)) {
  byId[Number(m[1])] = m[2];
  byName[m[2]] = Number(m[1]);
}

const messages = {};
const missingMessageType = [];
for (const m of text.matchAll(/([A-Za-z0-9_$]+)\._fields=\[([^\]]*)\]/g)) {
  const cls = m[1];
  const body = m[2];
  const fields = [];
  const usedIds = new Set();
  const usedNames = new Set();
  for (const o of body.matchAll(/\{[^{}]*\}/g)) {
    const s = o[0];
    const fm = s.match(/(?:[{,]|^)id:(0x[0-9a-fA-F]+|[0-9]+(?:\.[0-9]+)?(?:[eE][+\-]?[0-9]+)?)/);
    if (!fm) continue;
    const idVal = fm[1].startsWith("0x") ? parseInt(fm[1], 16) : Number(fm[1]);
    const nm = s.match(/name:"([^"]+)"/);
    if (!nm) continue;
    if (usedIds.has(idVal) || usedNames.has(nm[1])) continue;
    usedIds.add(idVal);
    usedNames.add(nm[1]);
    const f = { id: idVal, name: nm[1] };
    const tm = s.match(/type:"([^"]+)"/);
    if (tm) f.type = tm[1];
    const rm = s.match(/rule:"([^"]+)"/);
    if (rm) f.rule = rm[1];
    const mt = s.match(/messageType:[A-Za-z0-9_$]+\.([A-Za-z0-9_$]+)/);
    if (mt) f.messageType = mt[1];
    const kt = s.match(/keyType:"([^"]+)"/);
    if (kt) f.keyType = kt[1];
    const vt = s.match(/valueType:"([^"]+)"/);
    if (vt) f.valueType = vt[1];
    const vmt = s.match(/valueMessageType:[A-Za-z0-9_$]+\.([A-Za-z0-9_$]+)/);
    if (vmt) f.valueMessageType = vmt[1];
    if (/packed:!0/.test(s)) f.packed = true;
    if (f.type === "message" && !f.messageType) missingMessageType.push(cls + "." + f.name);
    fields.push(f);
  }
  messages[cls] = fields;
}

function fieldType(f) {
  if (f.rule === "map") {
    let vt = f.valueType;
    if (vt === "message") vt = f.valueMessageType || "bytes";
    return "map<" + (f.keyType || "int32") + ", " + vt + ">";
  }
  if (f.type === "message") return f.messageType || "bytes";
  return f.type || "int32";
}

const names = Object.keys(messages).sort();
const lines = [
  "// Auto-generated from Cocos protos.js bundle. Do not edit by hand.",
  "syntax = \"proto3\";",
  "package pb;",
  ""
];
for (const name of names) {
  lines.push("message " + name + " {");
  for (const f of messages[name]) {
    const label = f.rule === "repeated" ? "repeated " : "";
    const opt = f.packed ? " [packed = true]" : "";
    lines.push("  " + label + fieldType(f) + " " + f.name + " = " + f.id + opt + ";");
  }
  lines.push("}");
  lines.push("");
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(OUT + "/messages.proto", lines.join("\n"), "utf8");
fs.writeFileSync(OUT + "/registry.json", JSON.stringify({ byId, byName }, null, 2), "utf8");

const report = {
  messageCount: names.length,
  registryCount: Object.keys(byId).length,
  missingMessageType: missingMessageType.sort(),
  idsWithoutMessage: Object.keys(byId).filter((id) => !messages[byId[id]]).map((id) => byId[id] + "@" + id).sort()
};
fs.writeFileSync(OUT + "/extract_report.json", JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify({
  messageCount: report.messageCount,
  registryCount: report.registryCount,
  missingMessageType: report.missingMessageType.length,
  idsWithoutMessage: report.idsWithoutMessage.length
}, null, 2));
