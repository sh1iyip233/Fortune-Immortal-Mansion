"use strict";
/*
 * 造化仙府 Web 静态文件服务（带 Gzip/Brotli 压缩、ETag 与缓存头）
 * 相比 python -m http.server，可把 22MB+ JS/JSON 启动流量压缩 ~75%，
 * 并支持局域网手机直接访问。
 *
 * 用法：node serve.js [--port 8088] [--host 0.0.0.0]
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const zlib = require("zlib");

const ROOT = path.resolve(__dirname);
let PORT = Math.max(0, Number(process.env.ZH_WEB_PORT) || 0) || 8088;
let HOST = "0.0.0.0";
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === "--port" && process.argv[i + 1]) PORT = Number(process.argv[++i]) || 8088;
  else if (process.argv[i] === "--host" && process.argv[i + 1]) HOST = process.argv[++i];
}

function serverPort() {
  const n = Number(process.env.ZH_SERVER_PORT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 5300;
}

function normalizeBaseUrl(value) {
  let s = String(value || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = "http://" + s;
  return s.replace(/\/+$/, "");
}

function requestHostname(req) {
  const hostHeader = String((req.headers && req.headers.host) || "").trim();
  if (!hostHeader) return "127.0.0.1";
  if (hostHeader.charAt(0) === "[") {
    const end = hostHeader.indexOf("]");
    if (end > 0) return hostHeader.slice(0, end + 1);
  }
  const firstColon = hostHeader.indexOf(":");
  const lastColon = hostHeader.lastIndexOf(":");
  if (lastColon > 0 && firstColon === lastColon) return hostHeader.slice(0, lastColon);
  return hostHeader;
}

function runtimeConfigFor(req) {
  const host = requestHostname(req);
  const wsPort = serverPort();
  const apiBase = normalizeBaseUrl(process.env.ZH_API_BASE) || ("http://" + host + ":" + wsPort);
  const adminUrl = normalizeBaseUrl(process.env.ZH_ADMIN_URL) || ("http://" + host + ":" + wsPort + "/admin");
  return { apiBase: apiBase, adminUrl: adminUrl, wsPort: wsPort };
}

function sendRuntimeConfig(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    const errBody = Buffer.from(JSON.stringify({ ok: false, error: "Method Not Allowed" }), "utf8");
    res.writeHead(405, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": errBody.length,
      "Allow": "GET, HEAD",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*"
    });
    res.end(errBody);
    return;
  }
  const body = Buffer.from(JSON.stringify(runtimeConfigFor(req)), "utf8");
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*"
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

function parseRangeHeader(rangeHeader, total) {
  const raw = String(rangeHeader || "").trim();
  const unitMatch = /^bytes=(.+)$/i.exec(raw);
  if (!unitMatch) return { invalid: true };
  const spec = unitMatch[1].trim();
  if (!spec || spec.indexOf(",") >= 0) return { invalid: true };
  const pair = /^(\d*)-(\d*)$/.exec(spec);
  if (!pair) return { invalid: true };
  const startText = pair[1];
  const endText = pair[2];
  if (startText === "" && endText === "") return { invalid: true };
  if (!(total > 0)) return { invalid: true };
  let start;
  let end;
  if (startText === "") {
    const suffix = Number(endText);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(startText);
    if (!Number.isFinite(start) || start < 0 || start >= total) return { invalid: true };
    if (endText === "") {
      end = total - 1;
    } else {
      end = Number(endText);
      if (!Number.isFinite(end) || end < 0 || end < start) return { invalid: true };
      if (end >= total) end = total - 1;
    }
  }
  return { start: start, end: end };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".bin": "application/octet-stream",
  ".atlas": "text/plain; charset=utf-8",
  ".fnt": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".json", ".css", ".wasm", ".svg", ".atlas", ".fnt", ".txt"]);
// Bounded in-memory compressed response cache (max 48MB total) for hot static files.
const compCache = new Map();
let compCacheBytes = 0;
const MAX_CACHE_BYTES = 48 * 1024 * 1024;

function putCompCache(key, entry) {
  if (entry.buf.length > 16 * 1024 * 1024) return;
  while (compCacheBytes + entry.buf.length > MAX_CACHE_BYTES && compCache.size > 0) {
    const oldestKey = compCache.keys().next().value;
    const old = compCache.get(oldestKey);
    compCache.delete(oldestKey);
    compCacheBytes -= old.buf.length;
  }
  compCache.set(key, entry);
  compCacheBytes += entry.buf.length;
}

function cacheControlFor(relPath, ext) {
  if (relPath === "index.html" || relPath === "game.js" || relPath === "harness.js" || relPath === "auth.js" || relPath === "manifest.json" ||
      relPath === "app-config.json" || relPath === "src/settings.ac0b4.json") {
    return "no-cache";
  }
  // Versioned/hashed assets and config packs can be cached strongly.
  if (/config[\d.]+\.bin$/i.test(relPath)) return "no-cache";
  if (/\.[0-9a-f]{5}\.(json|js|png|jpg|webp|wasm)$/i.test(relPath)) {
    return "public, max-age=86400";
  }
  if (ext === ".js" || ext === ".wasm" || ext === ".png" || ext === ".jpg" || ext === ".webp") {
    return "public, max-age=3600";
  }
  return "public, max-age=300";
}

function sendStatic(req, res) {
  let urlPath = String(req.url || "/").split("?")[0];
  if (urlPath === "/runtime-config.json") {
    sendRuntimeConfig(req, res);
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    res.end();
    return;
  }
  try { urlPath = decodeURIComponent(urlPath); } catch (e) { res.writeHead(400); res.end(); return; }
  if (urlPath === "/") urlPath = "/index.html";

  const fullPath = path.resolve(ROOT, "." + urlPath);
  if (fullPath !== ROOT && !fullPath.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      // The WeChat file-system paths (/usr/...) are virtual; old Cocos cache
      // entries may still request them. They are not real missing assets, so
      // answer 204 instead of a 404 that pollutes the console.
      if (urlPath.indexOf("/usr/") === 0) {
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const relPath = path.relative(ROOT, fullPath).replace(/\\/g, "/");
    const ext = path.extname(fullPath).toLowerCase();
    const etag = 'W/"' + stat.size.toString(16) + "-" + Math.floor(stat.mtimeMs).toString(16) + '"';
    const cc = cacheControlFor(relPath, ext);
    const mime = MIME[ext] || "application/octet-stream";

    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, { "ETag": etag, "Cache-Control": cc, "Accept-Ranges": "bytes" });
      res.end();
      return;
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader !== undefined && rangeHeader !== null && String(rangeHeader).trim() !== "") {
      const parsedRange = parseRangeHeader(rangeHeader, stat.size);
      if (parsedRange.invalid) {
        res.writeHead(416, {
          "Content-Type": mime,
          "Content-Range": "bytes */" + stat.size,
          "Accept-Ranges": "bytes",
          "ETag": etag,
          "Cache-Control": cc,
          "Content-Length": 0
        });
        res.end();
        return;
      }
      const rangeLen = parsedRange.end - parsedRange.start + 1;
      res.writeHead(206, {
        "Content-Type": mime,
        "Content-Range": "bytes " + parsedRange.start + "-" + parsedRange.end + "/" + stat.size,
        "Content-Length": rangeLen,
        "Accept-Ranges": "bytes",
        "ETag": etag,
        "Cache-Control": cc,
        "Vary": "Accept-Encoding"
      });
      if (req.method === "HEAD") { res.end(); return; }
      const stream = fs.createReadStream(fullPath, { start: parsedRange.start, end: parsedRange.end });
      stream.on("error", function () { try { res.destroy(); } catch (e) {} });
      stream.pipe(res);
      return;
    }

    const ae = String(req.headers["accept-encoding"] || "");
    const wantCompress = COMPRESSIBLE.has(ext) && stat.size >= 1024;
    const enc = wantCompress
      ? (ae.includes("br") ? "br" : (ae.includes("gzip") ? "gzip" : ""))
      : "";

    const headers = {
      "Content-Type": mime,
      "ETag": etag,
      "Cache-Control": cc,
      "Vary": "Accept-Encoding",
      "Accept-Ranges": "bytes"
    };

    if (!enc) {
      headers["Content-Length"] = stat.size;
      res.writeHead(200, headers);
      if (req.method === "HEAD") { res.end(); return; }
      fs.createReadStream(fullPath).pipe(res);
      return;
    }

    const cacheKey = enc + ":" + relPath + ":" + etag;
    const cached = compCache.get(cacheKey);
    if (cached) {
      headers["Content-Encoding"] = enc;
      headers["Content-Length"] = cached.buf.length;
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : cached.buf);
      return;
    }

    fs.readFile(fullPath, (readErr, raw) => {
      if (readErr) { res.writeHead(500); res.end(); return; }
      const done = (zErr, out) => {
        if (zErr) {
          headers["Content-Length"] = raw.length;
          res.writeHead(200, headers);
          res.end(req.method === "HEAD" ? undefined : raw);
          return;
        }
        putCompCache(cacheKey, { buf: out });
        headers["Content-Encoding"] = enc;
        headers["Content-Length"] = out.length;
        res.writeHead(200, headers);
        res.end(req.method === "HEAD" ? undefined : out);
      };
      if (enc === "br") {
        // Large System.register bundles (main_game 8.9MB, MainBundleScript
        // 10.9MB) take ~20s to Brotli-compress at quality 4 on a low-end CPU.
        // Browsers abort the fetch long before that, which used to surface as
        // "[loadSubpackage fail] MainBundleScript Failed to fetch". Use a fast
        // quality for big files; the result is still cached for later requests.
        const big = raw.length > 2 * 1024 * 1024;
        zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: big ? 1 : 4 } }, done);
      } else {
        const big = raw.length > 2 * 1024 * 1024;
        zlib.gzip(raw, { level: big ? 1 : 6 }, done);
      }
    });
  });
}

const server = http.createServer(sendStatic);
server.listen(PORT, HOST, () => {
  console.log("==============================================");
  console.log(" 造化仙府 Web 静态服务（已开启 Brotli/Gzip 压缩）");
  console.log(" 本机访问: http://127.0.0.1:" + PORT + "/");
  console.log(" 运行时配置: http://127.0.0.1:" + PORT + "/runtime-config.json");
  if (HOST === "0.0.0.0") {
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      for (const info of ifaces[name] || []) {
        if (info.family === "IPv4" && !info.internal) {
          console.log(" 手机局域网: http://" + info.address + ":" + PORT + "/");
        }
      }
    }
  }
  console.log("==============================================");
});
