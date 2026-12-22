"use strict";
/*
 * Wire framing for the Cocos/WeChat "zaohua" client.
 *
 * Client -> Server frame (what ProtobufEncodeHandler produces):
 *   u16 BE msgId | u32 BE cSerialId | u32 BE secretHash | xor(protobuf body)
 * Server -> Client frame (what ProtobufDecodeHandler expects):
 *   u16 BE msgId | u32 BE cSerialId | u32 BE sSerialId | u8 compressType | xor(protobuf body)
 *
 * xor seed starts as (msgId + cSerialId); each byte advances the seed via
 *   seed = ((seed * 191231241 + 91102) >> 16) & 32767
 * and is XORed against the low 8 bits. compressType 0 = None, 1 = Deflate.
 */

const XOR_MULTIPLY = 191231241;
const XOR_EXTRA = 91102;

function tyrand(seed) {
  return ((seed * XOR_MULTIPLY + XOR_EXTRA) >> 16) & 32767;
}

function xorCoding(seed, buf) {
  let s = seed;
  for (let i = 0; i < buf.length; i++) {
    s = tyrand(s);
    buf[i] ^= (s & 255);
  }
  return buf;
}

function readUInt16BE(b, o) {
  return (((b[o] << 8) | b[o + 1]) >>> 0);
}
function readUInt32BE(b, o) {
  return (((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
}
function writeUInt16BE(b, o, v) {
  b[o] = (v >>> 8) & 255;
  b[o + 1] = v & 255;
}
function writeUInt32BE(b, o, v) {
  b[o] = (v >>> 24) & 255;
  b[o + 1] = (v >>> 16) & 255;
  b[o + 2] = (v >>> 8) & 255;
  b[o + 3] = v & 255;
}

function decodeClientFrame(buf) {
  if (!buf || buf.length < 10) return null;
  const msgId = readUInt16BE(buf, 0);
  const cSerialId = readUInt32BE(buf, 2);
  const hash = readUInt32BE(buf, 6);
  const body = Buffer.from(buf.subarray(10));
  xorCoding(msgId + cSerialId, body);
  return { msgId, cSerialId, hash, body };
}

function encodeServerFrame(msgId, cSerialId, sSerialId, bodyBuf, compressType) {
  const compress = compressType === undefined ? 0 : (compressType & 255);
  const body = Buffer.from(bodyBuf || []);
  xorCoding(msgId + cSerialId, body);
  const out = Buffer.alloc(11 + body.length);
  writeUInt16BE(out, 0, msgId);
  writeUInt32BE(out, 2, cSerialId);
  writeUInt32BE(out, 6, sSerialId);
  out[10] = compress;
  body.copy(out, 11);
  return out;
}

module.exports = {
  XOR_MULTIPLY,
  XOR_EXTRA,
  tyrand,
  xorCoding,
  decodeClientFrame,
  encodeServerFrame
};
