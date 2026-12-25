"use strict";
/*
 * Centralized server configuration and path resolution.
 *
 * Load order (later overrides earlier):
 *   1. server/config.json (or the file named by ZH_CONFIG)
 *   2. optional server/config.local.json (shallow merge of top-level keys
 *      and the `paths` object; ignored by git)
 *   3. environment variables (ZH_PORT, ZH_HOST, ZH_PANEL_PORT, ZH_PROTO_DIR,
 *      ZH_PROTO_PATH, ZH_REGISTRY_PATH, ZH_CONFIG_TABLES_DIR, ZH_DATA_DIR,
 *      ZH_SAVES_DIR, ZH_LOG_DIR)
 *
 * Absolute path values are used as-is; relative values are resolved against
 * SERVER_DIR, so the server runs the same from any working directory.
 */

const fs = require("fs");
const path = require("path");

const SERVER_DIR = path.resolve(__dirname, "..");
const PROJECT_ROOT = path.resolve(SERVER_DIR, "..");
const DEFAULT_CONFIG_PATH = path.join(SERVER_DIR, "config.json");
const LOCAL_CONFIG_PATH = path.join(SERVER_DIR, "config.local.json");

function resolveConfigPath() {
  const envCfg = process.env.ZH_CONFIG;
  if (!envCfg) return DEFAULT_CONFIG_PATH;
  if (path.isAbsolute(envCfg)) return path.normalize(envCfg);
  const fromCwd = path.resolve(process.cwd(), envCfg);
  if (fs.existsSync(fromCwd)) return fromCwd;
  return path.resolve(SERVER_DIR, envCfg);
}

const CONFIG_PATH = resolveConfigPath();
const configSources = [];

function readJsonIfExists(filePath, label) {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    configSources.push(label + ": " + filePath);
    return parsed;
  } catch (e) {
    throw new Error("failed to parse " + label + " (" + filePath + "): " + e.message);
  }
}

const baseCfg = readJsonIfExists(CONFIG_PATH, "config");
if (!baseCfg) {
  throw new Error("server config not found or unreadable: " + CONFIG_PATH);
}

const cfg = JSON.parse(JSON.stringify(baseCfg));
if (!cfg.paths || typeof cfg.paths !== "object") cfg.paths = {};

let localPaths = {};
if (CONFIG_PATH !== LOCAL_CONFIG_PATH) {
  const localCfg = readJsonIfExists(LOCAL_CONFIG_PATH, "config.local");
  if (localCfg) {
    Object.keys(localCfg).forEach(function (k) {
      if (k === "paths") return;
      cfg[k] = localCfg[k];
    });
    if (localCfg.paths && typeof localCfg.paths === "object") {
      localPaths = localCfg.paths;
      Object.assign(cfg.paths, localCfg.paths);
    }
  }
}

const envApplied = [];
function envValue(name) {
  const v = process.env[name];
  if (v === undefined || v === "") return "";
  envApplied.push(name);
  return v;
}

const envPort = envValue("ZH_PORT");
const envHost = envValue("ZH_HOST");
const envPanelPort = envValue("ZH_PANEL_PORT");
const envProtoDir = envValue("ZH_PROTO_DIR");
const envProtoPath = envValue("ZH_PROTO_PATH");
const envRegistryPath = envValue("ZH_REGISTRY_PATH");
const envConfigTablesDir = envValue("ZH_CONFIG_TABLES_DIR");
const envDataDir = envValue("ZH_DATA_DIR");
const envSavesDir = envValue("ZH_SAVES_DIR");
const envLogDir = envValue("ZH_LOG_DIR");
if (envApplied.length) configSources.push("env: " + envApplied.join(", "));

function toNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function resolvePath(value, fallback) {
  const raw = (value === undefined || value === null || String(value).trim() === "")
    ? fallback
    : String(value);
  if (!raw) return "";
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(SERVER_DIR, raw);
}

const PORT = toNumber(envPort || cfg.port, 5300);
const HOST = envHost || cfg.host || "0.0.0.0";
const PANEL_PORT = toNumber(envPanelPort || cfg.panelPort, 5301);

const pathsCfg = cfg.paths;

// protoDir override only takes over protoFile/registryFile when those were not
// explicitly overridden themselves (in config.local.json or via env).
const protoDirOverridden = Object.prototype.hasOwnProperty.call(localPaths, "protoDir") || !!envProtoDir;
const protoFileExplicit = Object.prototype.hasOwnProperty.call(localPaths, "protoFile") || !!envProtoPath;
const registryFileExplicit = Object.prototype.hasOwnProperty.call(localPaths, "registryFile") || !!envRegistryPath;

const PROTO_DIR = resolvePath(envProtoDir || pathsCfg.protoDir, "../proto");
const PROTO_PATH = resolvePath(
  envProtoPath || (protoDirOverridden && !protoFileExplicit ? path.join(PROTO_DIR, "messages.proto") : pathsCfg.protoFile),
  path.join(PROTO_DIR, "messages.proto")
);
const REGISTRY_PATH = resolvePath(
  envRegistryPath || (protoDirOverridden && !registryFileExplicit ? path.join(PROTO_DIR, "registry.json") : pathsCfg.registryFile),
  path.join(PROTO_DIR, "registry.json")
);

const CONFIG_TABLES_DIR = resolvePath(envConfigTablesDir || pathsCfg.configTablesDir, "./config_tables");
const DATA_DIR = resolvePath(envDataDir || pathsCfg.dataDir, "./data");

const rawSavesDir = envSavesDir || pathsCfg.savesDir;
const SAVES_DIR = (rawSavesDir && String(rawSavesDir).trim() !== "")
  ? resolvePath(rawSavesDir, "")
  : path.join(DATA_DIR, "saves");

const LOG_DIR = resolvePath(envLogDir || pathsCfg.logDir, "./logs");

const ACCOUNTS_PATH = path.join(DATA_DIR, "accounts.json");
const SESSIONS_PATH = path.join(DATA_DIR, "sessions.json");
const ROLE_SEQ_PATH = path.join(DATA_DIR, "role_seq.json");
const LEGACY_SAVE_PATH = path.join(DATA_DIR, "save.json");
const CHAT_DATA_PATH = path.join(DATA_DIR, "chat.json");
const WORLD_STATE_PATH = path.join(DATA_DIR, "world_state.json");
const GUILDS_PATH = path.join(DATA_DIR, "guilds.json");
const GIFT_CODES_PATH = path.join(DATA_DIR, "gift_codes.json");

module.exports = {
  SERVER_DIR,
  PROJECT_ROOT,
  CONFIG_PATH,
  CONFIG_LOCAL_PATH: LOCAL_CONFIG_PATH,
  CONFIG_SOURCES: configSources,
  PORT,
  HOST,
  PANEL_PORT,
  PROTO_DIR,
  PROTO_PATH,
  REGISTRY_PATH,
  CONFIG_TABLES_DIR,
  DATA_DIR,
  SAVES_DIR,
  LOG_DIR,
  ACCOUNTS_PATH,
  SESSIONS_PATH,
  ROLE_SEQ_PATH,
  LEGACY_SAVE_PATH,
  CHAT_DATA_PATH,
  WORLD_STATE_PATH,
  GUILDS_PATH,
  GIFT_CODES_PATH
};
