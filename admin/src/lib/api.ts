/**
 * 造化仙府 · 管理后台 REST API 客户端
 *
 * 与 @backend-api 契约（#6）严格对齐：
 * - 统一前缀：/api/admin（开发环境由 Vite 代理到 http://127.0.0.1:5300）
 * - 认证：`Authorization: Bearer <token>`，token 持久化于 localStorage `zh-admin-token`
 * - 响应信封：`{ ok: true, data }` / `{ ok: false, error }`，本层自动解包 `data`
 * - 分页：请求 `page` / `pageSize`（搜索参数为 `q`）；响应 `{ items, total, page, pageSize, totalPages }`
 * - 时间字段：毫秒时间戳
 */
import type {
  AccountBrief,
  AccountRecord,
  AccountRoleBrief,
  AccountsQuery,
  AdminUser,
  BanPayload,
  BroadcastPayload,
  BroadcastResult,
  BuildingInfo,
  ChangePasswordPayload,
  ChangePasswordResult,
  ChatChannel,
  ChatLogsResponse,
  ChatMessage,
  ChatQuery,
  ConfigTableData,
  ConfigTableInfo,
  ConfigTableQuery,
  DeleteChatResult,
  DeleteGuildResult,
  DistributionData,
  FieldChange,
  GrantEntry,
  GrantPayload,
  GrantResult,
  GuildDetail,
  GuildMember,
  GuildSummary,
  GuildUpdatePayload,
  InventoryItem,
  KickPayload,
  KickResult,
  LoginRequest,
  LoginResponse,
  MailAttachment,
  MailSendFailure,
  MemoryInfo,
  OnlinePlayer,
  OverviewData,
  OverviewStats,
  PageQuery,
  Paginated,
  PlayerDetail,
  PlayerGuildBrief,
  PlayerSummary,
  PlayerUpdatePayload,
  PlayerUpdateResult,
  RealmDistributionItem,
  RealmInfo,
  RequestLogEntry,
  RequestLogQuery,
  RequestLogsResponse,
  RequestStats,
  ResetPasswordPayload,
  ResetPasswordResult,
  SendMailPayload,
  SendMailResult,
  ServerConfigInfo,
  ServerInfo,
  TrendPoint,
  VipDistributionItem,
  VipInfo,
  WorldStateInfo,
} from "@/types/admin";

/* -------------------------------------------------------------------------- */
/*                               Token 管理                                  */
/* -------------------------------------------------------------------------- */

const API_BASE = "/api/admin";
const TOKEN_KEY = "zh-admin-token";

let memoryToken: string | null = null;
let tokenLoaded = false;
let unauthorizedHandler: (() => void) | null = null;

export function getToken(): string | null {
  if (!tokenLoaded) {
    try {
      memoryToken = window.localStorage.getItem(TOKEN_KEY);
    } catch {
      memoryToken = null;
    }
    tokenLoaded = true;
  }
  return memoryToken;
}

export function setToken(token: string | null): void {
  memoryToken = token;
  tokenLoaded = true;
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

/** 注册 401 未授权回调（由 AuthProvider 使用）。返回取消注册函数。 */
export function onUnauthorized(handler: () => void): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = null;
  };
}

/* -------------------------------------------------------------------------- */
/*                               错误与请求                                  */
/* -------------------------------------------------------------------------- */

export class ApiError extends Error {
  status: number;
  code?: string;
  payload?: unknown;

  constructor(message: string, status = 0, code?: string, payload?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function getErrorMessage(error: unknown, fallback = "操作失败，请稍后重试"): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error) return error.message || fallback;
  if (typeof error === "string" && error) return error;
  return fallback;
}

type QueryValue = string | number | boolean | null | undefined;

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  params?: Record<string, QueryValue>;
  auth?: boolean;
  signal?: AbortSignal;
  /** 跳过 401 全局登出处理（用于登录接口） */
  skipUnauthorizedHandler?: boolean;
}

function buildQuery(params?: Record<string, QueryValue>): string {
  if (!params) return "";
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") return;
    sp.set(key, String(value));
  });
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

function defaultErrorMessage(status: number): string {
  if (status === 400) return "请求参数有误";
  if (status === 401) return "登录已失效，请重新登录";
  if (status === 403) return "没有权限执行此操作";
  if (status === 404) return "请求的资源不存在";
  if (status === 409) return "操作冲突，请刷新后重试";
  if (status === 429) return "操作过于频繁，请稍后再试";
  if (status >= 500) return "服务器内部错误，请稍后重试";
  return `请求失败（HTTP ${status}）`;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = "GET",
    body,
    params,
    auth = true,
    signal,
    skipUnauthorizedHandler = false,
  } = options;

  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const token = getToken();
  if (auth && token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}${buildQuery(params)}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError("无法连接管理服务，请确认服务器已启动", 0, "NETWORK_ERROR");
  }

  const text = await res.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (res.status === 401 && !skipUnauthorizedHandler) {
    setToken(null);
    unauthorizedHandler?.();
  }

  const obj = isObj(payload) ? payload : null;
  const isEnvelopeFailure = obj !== null && obj.ok === false;

  if (!res.ok || isEnvelopeFailure) {
    const rawMessage = obj ? firstDef(obj.error, obj.message, obj.msg) : undefined;
    let message = rawMessage !== undefined ? String(rawMessage) : "";
    if (!message && payload === null && text && text.length <= 200) message = text.trim();
    if (!message) message = defaultErrorMessage(res.status);
    const code = obj && obj.code !== undefined ? String(obj.code) : undefined;
    throw new ApiError(message, res.status, code, payload);
  }

  if (obj && obj.ok === true && "data" in obj) {
    return obj.data as T;
  }
  return payload as T;
}

/** 通用请求入口（供需要自定义端点的页面使用）。 */
export function apiRequest<T = unknown>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  return request<T>(path, options);
}

/* -------------------------------------------------------------------------- */
/*                            通用归一化工具                                 */
/* -------------------------------------------------------------------------- */

type Dict = Record<string, any>;

function isObj(value: unknown): value is Dict {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function firstDef(...values: unknown[]): unknown {
  for (const v of values) {
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
}

function num(value: unknown, fallback = 0): number {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function optNum(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function str(value: unknown, fallback = ""): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function optStr(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function bool(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (["true", "1", "yes", "online", "on"].includes(v)) return true;
    if (["false", "0", "no", "offline", "off"].includes(v)) return false;
  }
  return fallback;
}

function optBool(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return bool(value, false);
}

function bytesOf(mem: Dict, key: string): number {
  const direct = mem[key] ?? mem[`${key}Bytes`] ?? mem[`${key}_bytes`];
  if (direct !== undefined && direct !== null) return num(direct);
  const mb = mem[`${key}MB`] ?? mem[`${key}Mb`] ?? mem[`${key}_mb`];
  if (mb !== undefined && mb !== null) return Math.round(num(mb) * 1024 * 1024);
  return 0;
}

/** 统一分页请求参数：page / pageSize / q */
function pageQuery(params: PageQuery = {}): Record<string, QueryValue> {
  const query: Record<string, QueryValue> = {
    page: params.page ?? 1,
    pageSize: params.pageSize ?? 20,
  };
  if (params.search && params.search.trim()) query.q = params.search.trim();
  return query;
}

function normalizePaged<T>(
  raw: unknown,
  mapItem: (item: unknown, index: number) => T,
  fallbackPage = 1,
  fallbackPageSize = 20
): Paginated<T> {
  const root: Dict = isObj(raw) ? raw : {};
  let listRaw: unknown = firstDef(
    root.items,
    root.list,
    root.rows,
    root.records,
    root.players,
    root.accounts,
    root.guilds,
    root.messages
  );
  if (Array.isArray(raw)) listRaw = raw;

  const items = Array.isArray(listRaw) ? listRaw.map(mapItem) : [];
  const total = num(firstDef(root.total, root.totalCount, root.count), items.length);
  const page = num(firstDef(root.page, root.currentPage), fallbackPage);
  const pageSize = num(firstDef(root.pageSize, root.limit, root.perPage), fallbackPageSize);
  const safeSize = Math.max(1, pageSize);
  const totalPages = num(
    firstDef(root.totalPages),
    Math.max(1, Math.ceil(Math.max(total, items.length) / safeSize))
  );
  return {
    items,
    total,
    page,
    pageSize: safeSize,
    totalPages,
  };
}

function normalizeItemsMap(raw: unknown): Record<string, number> {
  const result: Record<string, number> = {};
  if (isObj(raw)) {
    Object.entries(raw).forEach(([key, value]) => {
      const n = isObj(value)
        ? num(firstDef(value.count, value.num, value.amount, value.quantity, value.value))
        : num(value);
      if (key) result[key] = n;
    });
  } else if (Array.isArray(raw)) {
    raw.forEach((it) => {
      if (!isObj(it)) return;
      const id = str(firstDef(it.id, it.itemId, it.cfgId, it.item_id, it.key));
      if (!id) return;
      result[id] = num(firstDef(it.count, it.num, it.amount, it.quantity, it.value));
    });
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/*                             归一化：认证 / 概览                            */
/* -------------------------------------------------------------------------- */

function normalizeAdminUser(raw: unknown, fallbackUsername = "admin"): AdminUser {
  const src = isObj(raw) ? raw : {};
  const nested = firstDef(src.user, src.admin, src.me);
  const u: Dict = isObj(nested) ? nested : src;
  const username =
    str(firstDef(u.username, u.name, u.account, u.adminUsername, typeof raw === "string" ? raw : undefined), "") ||
    fallbackUsername;
  return {
    username,
    displayName: optStr(firstDef(u.displayName, u.nickname, u.name)) ?? username,
    role: optStr(firstDef(u.role, u.title)) ?? "管理员",
    createdAt: firstDef(u.createdAt, u.createTime) as number | string | undefined,
    expiresAt: firstDef(u.expiresAt, u.expireAt) as number | string | undefined,
    lastLoginAt: firstDef(u.lastLoginAt, u.loginAt) as number | string | null | undefined,
  };
}

function normalizeOnlinePlayer(raw: unknown): OnlinePlayer {
  const p = isObj(raw) ? raw : {};
  const roleId = num(firstDef(p.roleId, p.RoleId, p.id));
  return {
    roleId,
    userId: optNum(firstDef(p.userId, p.user_id, p.accountId)),
    username: optStr(firstDef(p.username, p.userName, p.account)),
    name: str(firstDef(p.name, p.nickname, p.roleName, p.Name), `道友 #${roleId}`),
    level: num(firstDef(p.level, p.Level, p.lv), 1),
    realm: num(firstDef(p.realm, p.realmLevel, p.Realm), 0),
    realmName: optStr(firstDef(p.realmName, p.realmTitle, p.RealmName)),
    combatPower: num(
      firstDef(p.combatPower, p.combat, p.power, p.combatScore, p.battleScore, p.CombatPower)
    ),
    vipLevel: num(firstDef(p.vipLevel, p.vip, p.VipLevel), 0),
    serverId: num(firstDef(p.serverId, p.ServerId), 1),
    saveKey: optStr(p.saveKey),
    connectedAt: optNum(firstDef(p.connectedAt, p.connectAt, p.loginAt)),
    lastActiveAt: optNum(firstDef(p.lastActiveAt, p.lastActive)),
    onlineMs: optNum(firstDef(p.onlineMs, p.connectedMs)),
    isOnline: bool(firstDef(p.isOnline, p.online), true),
  };
}

function formatHourLabel(ts: number): string {
  const ms = ts < 1e12 ? ts * 1000 : ts;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function normalizeTrend(raw: unknown): TrendPoint[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const points: TrendPoint[] = [];
    raw.forEach((item, idx) => {
      if (typeof item === "number") {
        points.push({ label: String(idx + 1), online: item, requests: 0 });
        return;
      }
      if (!isObj(item)) return;
      const ts = optNum(firstDef(item.ts, item.timestamp, item.time, item.t, item.bucketStart));
      const label =
        optStr(firstDef(item.time, item.label, item.hour, item.timeLabel, item.slot, item.name)) ??
        (ts !== undefined ? formatHourLabel(ts) : String(idx + 1));
      points.push({
        label,
        timestamp: ts,
        online: num(
          firstDef(
            item.activePlayers,
            item.online,
            item.onlinePlayers,
            item.onlineCount,
            item.active,
            item.value,
            item.count
          )
        ),
        requests: num(firstDef(item.requests, item.requestCount, item.reqCount, item.reqs)),
      });
    });
    return points;
  }
  if (!isObj(raw)) return [];
  const pointsRaw = firstDef(raw.points, raw.buckets, raw.items, raw.list, raw.series);
  if (Array.isArray(pointsRaw)) return normalizeTrend(pointsRaw);
  const labelsRaw = firstDef(raw.labels, raw.hours, raw.times);
  if (Array.isArray(labelsRaw)) {
    const onlineRaw = firstDef(raw.online, raw.activePlayers, raw.onlinePlayers, raw.values);
    const requestsRaw = firstDef(raw.requests, raw.counts);
    const len = Math.max(
      labelsRaw.length,
      Array.isArray(onlineRaw) ? onlineRaw.length : 0,
      Array.isArray(requestsRaw) ? requestsRaw.length : 0
    );
    const out: TrendPoint[] = [];
    for (let i = 0; i < len; i++) {
      out.push({
        label: str(labelsRaw[i], String(i + 1)),
        online: Array.isArray(onlineRaw) ? num(onlineRaw[i]) : 0,
        requests: Array.isArray(requestsRaw) ? num(requestsRaw[i]) : 0,
      });
    }
    return out;
  }
  return [];
}

function normalizeRequestStats(raw: unknown): RequestStats {
  const src: Dict = isObj(raw) ? raw : {};
  const topRaw = firstDef(src.topMessages, src.top, src.topRequests, src.byMessage);
  let topMessages: Array<{ name: string; count: number }> = [];
  if (Array.isArray(topRaw)) {
    topMessages = topRaw
      .map((item) => {
        if (!isObj(item)) return null;
        const name = str(firstDef(item.name, item.req, item.message, item.msg, item.key));
        if (!name) return null;
        return { name, count: num(firstDef(item.count, item.total, item.value, item.requests)) };
      })
      .filter((x): x is { name: string; count: number } => x !== null);
  } else if (isObj(topRaw)) {
    topMessages = Object.entries(topRaw).map(([name, count]) => ({ name, count: num(count) }));
  }
  const totalRequests = num(firstDef(src.totalRequests, src.total, src.count));
  return {
    total: totalRequests,
    totalRequests,
    today: num(firstDef(src.today, src.todayRequests)),
    c2s: num(src.c2s),
    s2c: num(src.s2c),
    topMessages,
    scannedLines: num(firstDef(src.scannedLines, src.scanned)),
  };
}

function normalizeDistribution(raw: unknown): DistributionData {
  const src: Dict = isObj(raw) ? raw : {};
  const realmsRaw = src.realms;
  const vipRaw = firstDef(src.vipLevels, src.vips);
  const realms: RealmDistributionItem[] = Array.isArray(realmsRaw)
    ? realmsRaw
        .map((r, idx): RealmDistributionItem => {
          const o = isObj(r) ? r : {};
          const realm = num(firstDef(o.realm, o.level, o.id), idx + 1);
          return {
            realm,
            name: str(firstDef(o.name, o.realmName, o.label), `境界 ${realm}`),
            count: num(firstDef(o.count, o.value, o.players)),
          };
        })
        .filter((r) => r.count >= 0)
    : [];
  const vipLevels: VipDistributionItem[] = Array.isArray(vipRaw)
    ? vipRaw.map((v) => {
        const o = isObj(v) ? v : {};
        return {
          level: num(firstDef(o.level, o.vipLevel, o.id)),
          count: num(firstDef(o.count, o.value, o.players)),
        };
      })
    : [];
  return { realms, vipLevels };
}

function normalizeOverview(raw: unknown): OverviewData {
  const root: Dict = isObj(raw) ? raw : {};
  const serverRaw: Dict = isObj(root.server) ? root.server : root;
  const memRaw: Dict = isObj(root.memory)
    ? root.memory
    : isObj(serverRaw.memory)
      ? serverRaw.memory
      : {};

  const memory: MemoryInfo = {
    rss: bytesOf(memRaw, "rss"),
    heapTotal: bytesOf(memRaw, "heapTotal"),
    heapUsed: bytesOf(memRaw, "heapUsed"),
    external: bytesOf(memRaw, "external"),
    arrayBuffers: bytesOf(memRaw, "arrayBuffers"),
    rssMB: optNum(firstDef(memRaw.rssMB, memRaw.rssMb)),
    heapTotalMB: optNum(firstDef(memRaw.heapTotalMB, memRaw.heapTotalMb)),
    heapUsedMB: optNum(firstDef(memRaw.heapUsedMB, memRaw.heapUsedMb)),
  };

  const uptimeSec = num(firstDef(serverRaw.uptimeSec, serverRaw.uptime));
  const uptimeMs = num(
    firstDef(serverRaw.uptimeMs, uptimeSec > 0 ? uptimeSec * 1000 : undefined),
    uptimeSec * 1000
  );

  const server: ServerInfo = {
    status:
      str(firstDef(serverRaw.status, root.status), "online") === "offline"
        ? "offline"
        : "online",
    startedAt: optNum(firstDef(serverRaw.startedAt, root.startedAt)),
    uptimeSec: uptimeSec || Math.floor(uptimeMs / 1000),
    uptimeMs: uptimeMs || uptimeSec * 1000,
    nodeVersion: str(firstDef(serverRaw.nodeVersion, root.nodeVersion), "—"),
    pid: optNum(firstDef(serverRaw.pid, root.pid)),
    port: optNum(firstDef(serverRaw.port, root.port)),
    host: optStr(firstDef(serverRaw.host, root.host)),
    panelPort: optNum(firstDef(serverRaw.panelPort, root.panelPort)),
    memory,
    onlineClients: optNum(firstDef(serverRaw.onlineClients, root.onlineClients)),
  };

  const onlineListRaw = firstDef(root.onlinePlayers, root.online, serverRaw.onlinePlayers);
  const onlinePlayers: OnlinePlayer[] = Array.isArray(onlineListRaw)
    ? onlineListRaw.map(normalizeOnlinePlayer)
    : [];

  const statsRaw: Dict = isObj(root.stats) ? root.stats : {};
  const totalPlayers = num(firstDef(statsRaw.totalPlayers, statsRaw.totalRoles, statsRaw.totalSaves));
  const stats: OverviewStats = {
    onlinePlayers: num(
      firstDef(
        statsRaw.onlinePlayers,
        statsRaw.onlineCount,
        Array.isArray(onlineListRaw) ? onlineListRaw.length : undefined
      ),
      onlinePlayers.length
    ),
    totalAccounts: num(firstDef(statsRaw.totalAccounts, statsRaw.accounts)),
    totalRoles: num(firstDef(statsRaw.totalRoles, totalPlayers)),
    totalPlayers,
    totalGuilds: num(firstDef(statsRaw.totalGuilds, statsRaw.guilds)),
    chatMessages: num(statsRaw.chatMessages),
    onlineChatSessions: num(statsRaw.onlineChatSessions),
  };

  const trendRaw = firstDef(root.activityTrend, root.trend, root.trends);
  let trendIntervalMinutes = 5;
  let trendWindowMinutes = 60;
  let trend: TrendPoint[] = [];
  if (isObj(trendRaw)) {
    trendIntervalMinutes = num(firstDef(trendRaw.intervalMinutes), 5);
    trendWindowMinutes = num(firstDef(trendRaw.windowMinutes), 60);
    trend = normalizeTrend(firstDef(trendRaw.points, trendRaw.buckets, trendRaw.items, trendRaw.list, trendRaw));
  } else {
    trend = normalizeTrend(trendRaw);
  }

  return {
    server,
    stats,
    onlinePlayers,
    trend,
    trendIntervalMinutes,
    trendWindowMinutes,
    distribution: normalizeDistribution(firstDef(root.distribution, root.distributions)),
    requestStats: normalizeRequestStats(firstDef(root.requestStats, root.request, root.requests)),
    generatedAt: optStr(firstDef(root.generatedAt, root.timestamp)),
  };
}

/* -------------------------------------------------------------------------- */
/*                     归一化：角色 / 账号 / 仙盟 / 聊天 / 日志               */
/* -------------------------------------------------------------------------- */

function normalizeAccountBrief(raw: unknown): AccountBrief | null {
  if (!isObj(raw)) return null;
  if (Object.keys(raw).length === 0) return null;
  return {
    userId: optNum(raw.userId),
    username: optStr(firstDef(raw.username, raw.name)),
    nickname: optStr(raw.nickname),
    createdAt: optNum(firstDef(raw.createdAt, raw.createTime)),
    lastLoginAt: optNum(firstDef(raw.lastLoginAt, raw.lastLogin)),
    banned: optBool(firstDef(raw.banned, raw.isBanned)),
    banReason: optStr(raw.banReason),
  };
}

function normalizePlayerSummary(raw: unknown): PlayerSummary {
  const p = isObj(raw) ? raw : {};
  const profile: Dict = isObj(p.profile) ? p.profile : p;
  const accountRaw = p.account;
  const accountObj: Dict | null = isObj(accountRaw) ? accountRaw : null;
  const accountBrief: AccountBrief | null = accountObj
    ? normalizeAccountBrief(accountObj)
    : null;
  const roleId = num(firstDef(profile.roleId, p.roleId, p.id, profile.id));
  const username = optStr(
    firstDef(
      p.username,
      accountObj?.username,
      typeof accountRaw === "string" ? accountRaw : undefined,
      p.userName
    )
  );
  const src: Dict = profile === p ? p : { ...p, ...profile };
  const currencies = normalizeItemsMap(firstDef(p.currencies, profile.currencies, p.items, p.bag));
  const online = bool(firstDef(p.online, p.isOnline, p.connected), false);

  return {
    roleId,
    userId: optNum(firstDef(p.userId, accountObj?.userId, profile.userId, p.uid)),
    saveKey: optStr(firstDef(p.saveKey, p.save_key)),
    serverId: num(firstDef(p.serverId, profile.serverId), 1),
    username,
    account: accountBrief,
    name: str(
      firstDef(src.name, src.nickname, p.roleName, profile.roleName, p.Name),
      `角色 #${roleId}`
    ),
    level: num(firstDef(src.level, p.lv), 1),
    realm: num(firstDef(src.realm, p.realmLevel), 1),
    realmName: optStr(firstDef(src.realmName, p.realmTitle, p.realmLabel)),
    combatPower: num(
      firstDef(
        p.combatPower,
        profile.combatPower,
        p.combat,
        p.power,
        p.battleScore,
        p.combatScore
      )
    ),
    vipLevel: num(firstDef(p.vipLevel, profile.vipLevel, p.vip), 0),
    vipExp: optNum(firstDef(p.vipExp, profile.vipExp, p.vip_exp)),
    currencies,
    online,
    guildId: optNum(firstDef(p.guildId, profile.guildId, isObj(p.guild) ? p.guild.id : undefined)),
    guildName: optStr(
      firstDef(p.guildName, profile.guildName, isObj(p.guild) ? p.guild.name : undefined)
    ),
    banned: bool(firstDef(p.banned, profile.banned, accountObj?.banned), false),
    banReason: optStr(firstDef(p.banReason, profile.banReason, accountObj?.banReason)),
    lastLogin: optNum(firstDef(p.lastLogin, profile.lastLogin, p.lastLoginAt, profile.lastLoginAt)),
    lastOffline: optNum(firstDef(p.lastOffline, profile.lastOffline)),
    lastActiveAt: optNum(
      firstDef(
        p.lastActiveAt,
        profile.lastActiveAt,
        p.lastOffline,
        profile.lastOffline,
        p.lastLogin,
        profile.lastLogin
      )
    ),
    createdAt: optNum(firstDef(p.createdAt, profile.createdAt, profile.createTime, p.createTime)),
    mailCount: optNum(firstDef(p.mailCount, p.mailsCount)),
    buildingCount: optNum(firstDef(p.buildingCount, p.buildingsCount)),
    fairyCount: optNum(firstDef(p.fairyCount, p.fairiesCount)),
    petCount: optNum(firstDef(p.petCount, p.petsCount)),
    apprenticeCount: optNum(firstDef(p.apprenticeCount, p.apprenticesCount)),
  };
}

function normalizeInventory(raw: unknown): InventoryItem[] {
  const list: InventoryItem[] = [];
  if (Array.isArray(raw)) {
    raw.forEach((it) => {
      if (!isObj(it)) return;
      const id = str(firstDef(it.id, it.itemId, it.cfgId, it.item_id, it.key));
      if (!id) return;
      list.push({
        id,
        count: num(firstDef(it.count, it.num, it.amount, it.quantity, it.value)),
        name: optStr(firstDef(it.name, it.itemName, it.label)),
        icon: optStr(firstDef(it.icon, it.iconName)),
        type: optNum(it.type),
      });
    });
  } else if (isObj(raw)) {
    Object.entries(raw).forEach(([id, value]) => {
      if (isObj(value)) {
        list.push({
          id,
          count: num(firstDef(value.count, value.num, value.amount, value.quantity)),
          name: optStr(firstDef(value.name, value.itemName)),
          icon: optStr(value.icon),
          type: optNum(value.type),
        });
      } else {
        list.push({ id, count: num(value) });
      }
    });
  }
  return list;
}

function normalizePlayerDetail(raw: unknown): PlayerDetail {
  const root: Dict = isObj(raw) ? raw : {};
  const profile: Dict = isObj(root.profile)
    ? root.profile
    : isObj(root.player)
      ? root.player
      : {};
  const merged: Dict = profile === root ? root : { ...root, ...profile, profile };
  const summary = normalizePlayerSummary(merged);

  // 原始存档对象
  let rawSave: Record<string, unknown> | null = null;
  let rawSaveString = "";
  const rawSaveCandidate = firstDef(root.rawSave, root.save, root.raw, root.saveJson, root.rawJson);
  if (isObj(rawSaveCandidate)) {
    rawSave = rawSaveCandidate;
  } else if (typeof rawSaveCandidate === "string" && rawSaveCandidate.trim()) {
    rawSaveString = rawSaveCandidate;
    try {
      const parsed = JSON.parse(rawSaveCandidate);
      if (isObj(parsed)) rawSave = parsed;
    } catch {
      /* 保留原始字符串 */
    }
  }
  const rawSaveJson = rawSaveString || (rawSave ? JSON.stringify(rawSave, null, 2) : "");

  // 货币：详情接口根节点 currencies 优先
  const currencies = normalizeItemsMap(
    firstDef(root.currencies, summary.currencies, rawSave?.currencies, rawSave?.items)
  );

  // 背包物品
  let inventory = normalizeInventory(firstDef(root.items, root.inventory, root.bag));
  if (inventory.length === 0 && rawSave && isObj(rawSave.items)) {
    inventory = normalizeInventory(rawSave.items);
  }

  // 建筑
  const buildingsRaw = firstDef(root.buildings, rawSave?.buildings);
  const buildings: BuildingInfo[] = [];
  if (Array.isArray(buildingsRaw)) {
    buildingsRaw.forEach((b, idx) => {
      if (!isObj(b)) return;
      buildings.push({
        id: str(firstDef(b.id, b.cfgId, b.buildingId, b.key), String(idx)),
        name: optStr(firstDef(b.name, b.title, b.buildingName)),
        level: num(firstDef(b.level, b.lv, b.grade), 0),
        upgradeEnd: optNum(firstDef(b.upgradeEnd, b.upgrade_end)),
        lastCollect: optNum(firstDef(b.lastCollect, b.last_collect)),
        fairiesCount: optNum(firstDef(b.fairiesCount, b.fairies_count)),
        apprenticesCount: optNum(firstDef(b.apprenticesCount, b.apprentices_count)),
      });
    });
  } else if (isObj(buildingsRaw)) {
    Object.entries(buildingsRaw).forEach(([key, value]) => {
      if (isObj(value)) {
        buildings.push({
          id: str(firstDef(value.id, value.cfgId, value.key), key),
          name: optStr(firstDef(value.name, value.title)),
          level: num(firstDef(value.level, value.lv, value.grade), 0),
        });
      } else {
        buildings.push({ id: key, level: num(value) });
      }
    });
  }

  // 境界：详情接口 realm: { level, name }
  const realmRaw = firstDef(
    root.realm,
    root.realmInfo,
    rawSave && isObj(rawSave.realm) ? rawSave.realm : undefined
  );
  let realmInfo: RealmInfo | null = null;
  if (isObj(realmRaw)) {
    const lvl = optNum(firstDef(realmRaw.level, realmRaw.realm, realmRaw.realmId));
    realmInfo = {
      level: lvl,
      realm: lvl ?? summary.realm,
      name: optStr(firstDef(realmRaw.name, realmRaw.realmName)),
      exp: optNum(firstDef(realmRaw.exp, realmRaw.experience)),
    };
  } else if (summary.realm > 0) {
    realmInfo = { level: summary.realm, realm: summary.realm, name: summary.realmName };
  }

  // VIP：详情接口 vip: { level, exp, signCount, endTimeMs }
  const vipRaw = firstDef(root.vip, root.vipInfo);
  let vipInfo: VipInfo | null = null;
  if (isObj(vipRaw)) {
    vipInfo = {
      level: num(firstDef(vipRaw.level, vipRaw.vipLevel, vipRaw.lv), summary.vipLevel),
      exp: optNum(firstDef(vipRaw.exp, vipRaw.vipExp, vipRaw.experience)),
      signCount: optNum(firstDef(vipRaw.signCount, vipRaw.sign_count)),
      endTimeMs: optNum(firstDef(vipRaw.endTimeMs, vipRaw.endTime)),
    };
  } else if (summary.vipLevel > 0 || summary.vipExp !== undefined) {
    vipInfo = { level: summary.vipLevel, exp: summary.vipExp };
  }

  // 仙盟
  const guildRaw = firstDef(root.guild, rawSave?.guild);
  let guild: PlayerGuildBrief | null = null;
  if (
    isObj(guildRaw) &&
    (guildRaw.id !== undefined || guildRaw.guildId !== undefined || guildRaw.name)
  ) {
    guild = {
      id: optNum(firstDef(guildRaw.id, guildRaw.guildId)),
      name: optStr(firstDef(guildRaw.name, guildRaw.guildName)),
      level: optNum(firstDef(guildRaw.level, guildRaw.guildLevel)),
      notice: optStr(guildRaw.notice),
      position: optNum(firstDef(guildRaw.position, guildRaw.pos)),
    };
  } else if (summary.guildId) {
    guild = { id: summary.guildId, name: summary.guildName };
  }

  const arr = (key: string): unknown[] => {
    const v = firstDef(root[key], rawSave?.[key]);
    return Array.isArray(v) ? v : [];
  };

  const mailCount = num(
    firstDef(
      root.mailCount,
      Array.isArray(root.mails) ? root.mails.length : undefined,
      Array.isArray(rawSave?.mails) ? rawSave.mails.length : undefined
    ),
    0
  );

  return {
    ...summary,
    currencies,
    profile: isObj(root.profile) ? (root.profile as Record<string, unknown>) : undefined,
    inventory,
    buildings,
    realmInfo,
    vipInfo,
    fairies: arr("fairies"),
    gears: arr("gears"),
    artifacts: arr("artifacts"),
    pets: arr("pets"),
    apprentices: arr("apprentices"),
    guild,
    mailCount,
    rawSave,
    rawSaveJson,
  };
}

function normalizeAccountRoleBrief(raw: unknown): AccountRoleBrief {
  const r = isObj(raw) ? raw : {};
  const roleId = num(firstDef(r.roleId, r.RoleId, r.id));
  return {
    roleId,
    serverId: optNum(firstDef(r.serverId, r.ServerId)),
    saveKey: optStr(r.saveKey),
    name: str(firstDef(r.name, r.roleName, r.nickname), `角色 #${roleId}`),
    level: num(firstDef(r.level, r.lv), 1),
    realm: num(firstDef(r.realm, r.realmLevel), 1),
    realmName: optStr(firstDef(r.realmName, r.realmTitle)),
    combatPower: num(firstDef(r.combatPower, r.combat, r.battleScore, r.power)),
    vipLevel: optNum(firstDef(r.vipLevel, r.vip)),
    online: bool(firstDef(r.online, r.isOnline), false),
    lastLogin: optNum(firstDef(r.lastLogin, r.lastLoginAt)),
  };
}

function normalizeAccountRecord(raw: unknown): AccountRecord {
  const a = isObj(raw) ? raw : {};
  const rolesRaw = firstDef(a.roles, a.roleList);
  const roles = Array.isArray(rolesRaw) ? rolesRaw.map(normalizeAccountRoleBrief) : [];
  return {
    userId: num(firstDef(a.userId, a.id, a.uid)),
    username: str(firstDef(a.username, a.account, a.name), "未知账号"),
    nickname: optStr(firstDef(a.nickname, a.nickName)),
    createdAt: optNum(firstDef(a.createdAt, a.createTime)),
    lastLoginAt: optNum(firstDef(a.lastLoginAt, a.lastLogin)),
    banned: bool(firstDef(a.banned, a.isBanned), false),
    banReason: optStr(firstDef(a.banReason, a.reason)),
    bannedAt: optNum(firstDef(a.bannedAt, a.banAt)),
    roleCount: num(
      firstDef(a.roleCount, Array.isArray(rolesRaw) ? rolesRaw.length : undefined),
      roles.length
    ),
    roles,
  };
}

function guildPositionName(position: number): string {
  switch (position) {
    case 1:
      return "盟主";
    case 2:
      return "副盟主";
    case 3:
      return "长老";
    case 4:
      return "核心成员";
    default:
      return "成员";
  }
}

function normalizeGuildSummary(raw: unknown): GuildSummary {
  const g = isObj(raw) ? raw : {};
  const hall = isObj(g.hall) ? g.hall : {};
  const membersLen = Array.isArray(g.members) ? g.members.length : undefined;
  return {
    id: num(firstDef(g.id, g.guildId, g.guild_id)),
    name: str(firstDef(g.name, g.guildName), "未命名仙盟"),
    simpleName: optStr(firstDef(g.simpleName, g.shortName)),
    level: num(firstDef(g.level, g.guildLevel), 1),
    exp: optNum(firstDef(g.exp, g.experience)),
    funds: num(firstDef(g.funds, g.fund, g.money, g.wealth, hall.material)),
    hallLevel: optNum(firstDef(g.hallLevel, hall.level)),
    memberCount: num(firstDef(g.memberCount, g.membersCount, membersLen), membersLen ?? 0),
    maxMembers: optNum(firstDef(g.maxMembers, g.memberLimit)),
    presidentRoleId: optNum(firstDef(g.presidentRoleId, g.leaderRoleId, g.presidentId)),
    presidentName: optStr(firstDef(g.presidentName, g.leaderName)),
    notice: str(firstDef(g.notice, g.announcement), ""),
    innerNotice: optStr(firstDef(g.innerNotice, g.internalNotice)),
    needApprove: optBool(g.needApprove),
    createTime: optNum(firstDef(g.createTime, g.createdAt)),
  };
}

function normalizeGuildMember(raw: unknown): GuildMember {
  const m = isObj(raw) ? raw : {};
  const position = num(firstDef(m.position, m.pos, m.rank, m.guildPos), 12);
  return {
    roleId: num(firstDef(m.roleId, m.RoleId, m.id)),
    name: str(firstDef(m.name, m.roleName, m.nickname), "无名道友"),
    position,
    positionName: optStr(firstDef(m.positionName, m.posName, m.title)) ?? guildPositionName(position),
    joinTimestamp: optNum(firstDef(m.joinTimestamp, m.joinTime, m.joinAt)),
    combatPower: num(firstDef(m.combatPower, m.battleScore, m.combat, m.power)),
    realm: optNum(firstDef(m.realm, m.Realm)),
    professionId: optNum(firstDef(m.professionId, m.profession)),
    sex: optNum(m.sex),
    online: bool(firstDef(m.online, m.isOnline), false),
  };
}

function normalizeGuildDetail(raw: unknown): GuildDetail {
  const root: Dict = isObj(raw) ? raw : {};
  const guildObj: Dict = isObj(root.guild) ? root.guild : root;
  const summary = normalizeGuildSummary({ ...root, ...guildObj });
  const membersRaw = firstDef(root.members, guildObj.members);
  const members = Array.isArray(membersRaw)
    ? membersRaw.map(normalizeGuildMember).sort((a, b) => a.position - b.position)
    : [];
  return {
    ...summary,
    memberCount: summary.memberCount || members.length,
    members,
    appliesCount: optNum(firstDef(root.appliesCount, guildObj.appliesCount)),
    flag: optNum(firstDef(guildObj.flag, root.flag)),
    flagColor: optNum(firstDef(guildObj.flagColor, root.flagColor)),
    joinTime: optNum(firstDef(guildObj.joinTime, root.joinTime)),
    raw: isObj(root.guild) ? guildObj : root,
  };
}

function normalizeChatMessage(raw: unknown): ChatMessage {
  const m = isObj(raw) ? raw : {};
  const messageId = optNum(firstDef(m.messageId, m.msgId, m.id));
  const channelId = str(firstDef(m.channelId, m.channel, m.channelName), "");
  const sendLocalTime = optNum(firstDef(m.sendLocalTime, m.sendTime, m.time));
  const serverTime = optNum(firstDef(m.serverTime, m.timestamp));
  return {
    id: str(firstDef(m.id, m._id, m.messageId, m.msgId), messageId !== undefined ? String(messageId) : ""),
    messageId,
    channelId,
    channel: channelId,
    channelType: optNum(firstDef(m.channelType, m.channel_type)),
    channelLabel: optStr(firstDef(m.channelLabel, m.channelName, m.label)) ?? channelId,
    content: str(firstDef(m.content, m.text, m.message), ""),
    senderUserId: optNum(firstDef(m.senderUserId, m.userId)),
    senderRoleId: optNum(firstDef(m.senderRoleId, m.roleId)),
    senderName: str(firstDef(m.senderName, m.sender, m.name), "未知玩家"),
    senderGuildId: optStr(m.senderGuildId),
    senderGuildName: optStr(m.senderGuildName),
    type: optNum(m.type),
    serverTime,
    sendLocalTime,
    sendTime: sendLocalTime ?? serverTime,
  };
}

function normalizeChatChannel(raw: unknown): ChatChannel {
  const c = isObj(raw) ? raw : {};
  const channelId = str(firstDef(c.channelId, c.id, c.channel), "");
  return {
    channelId,
    channelType: optNum(c.channelType),
    label: str(firstDef(c.label, c.name, c.channelLabel, c.title), channelId || "未命名频道"),
    count: num(firstDef(c.count, c.total, c.messages)),
  };
}

function normalizeRequestLogEntry(raw: unknown, index: number): RequestLogEntry {
  let src: Dict = isObj(raw) ? raw : {};
  let rawLine: string | undefined;
  if (typeof raw === "string") {
    rawLine = raw;
    try {
      const parsed = JSON.parse(raw);
      if (isObj(parsed)) src = parsed;
    } catch {
      /* 非 JSON 行 */
    }
  }
  const body = firstDef(src.body, src.payload, src.data);
  const bodyObj: Dict = isObj(body) ? body : {};
  const bodyPlayer: Dict = isObj(bodyObj.player) ? bodyObj.player : {};
  const reqName = str(firstDef(src.req, src.msgName, src.message, src.name, src.command), "");
  const roleId = optNum(
    firstDef(
      src.roleId,
      src.role_id,
      bodyObj.roleId,
      bodyObj.RoleId,
      bodyPlayer.roleId,
      bodyPlayer.RoleId
    )
  );
  return {
    index,
    time: num(firstDef(src.time, src.t, src.ts, src.timestamp, src.serverTime)),
    dir: str(firstDef(src.dir, src.direction), "").toLowerCase(),
    req: reqName,
    res: optStr(firstDef(src.res, src.respName, src.response)),
    roleId,
    userId: optNum(firstDef(src.userId, src.user_id, bodyObj.userId, bodyObj.UserId)),
    msgName: optStr(firstDef(src.msgName, reqName)),
    body,
    raw: rawLine,
  };
}

/* -------------------------------------------------------------------------- */
/*                                    API                                    */
/* -------------------------------------------------------------------------- */

export const api = {
  /* ------------------------------- 认证 ------------------------------- */
  async login(payload: LoginRequest): Promise<LoginResponse> {
    const raw = await request<unknown>("/login", {
      method: "POST",
      body: payload,
      auth: false,
      skipUnauthorizedHandler: true,
    });
    const obj: Dict = isObj(raw) ? raw : {};
    const token = str(firstDef(obj.token, obj.sessionToken, obj.accessToken));
    if (!token) {
      throw new ApiError("登录响应缺少会话令牌", 500, "INVALID_RESPONSE", raw);
    }
    const username = str(
      firstDef(
        obj.username,
        isObj(obj.user) ? obj.user.username : undefined,
        isObj(obj.admin) ? obj.admin.username : undefined
      ),
      payload.username
    );
    const expiresAt = firstDef(obj.expiresAt, obj.expireAt) as
      | number
      | string
      | null
      | undefined;
    const user: AdminUser = {
      username,
      displayName: username,
      role: optStr(firstDef(obj.role, isObj(obj.user) ? obj.user.role : undefined)) ?? "管理员",
      expiresAt: expiresAt ?? undefined,
    };
    return { token, username, expiresAt, user };
  },

  async logout(): Promise<void> {
    try {
      await request<unknown>("/logout", { method: "POST" });
    } catch {
      /* 即便后端异常或会话已过期，本地仍会清理 token */
    }
  },

  async me(): Promise<AdminUser> {
    const raw = await request<unknown>("/me");
    return normalizeAdminUser(raw);
  },

  async changePassword(payload: ChangePasswordPayload): Promise<ChangePasswordResult> {
    const raw = await request<unknown>("/change-password", {
      method: "POST",
      body: payload,
    });
    const obj: Dict = isObj(raw) ? raw : {};
    const token = optStr(firstDef(obj.token, obj.sessionToken, obj.accessToken));
    const requireRaw = firstDef(obj.requireRelogin, obj.reloginRequired, obj.mustRelogin);
    const requireRelogin = requireRaw !== undefined ? bool(requireRaw) : !token;
    return {
      username: optStr(
        firstDef(
          obj.username,
          isObj(obj.user) ? obj.user.username : undefined,
          isObj(obj.admin) ? obj.admin.username : undefined
        )
      ),
      token,
      createdAt: firstDef(obj.createdAt, obj.createTime) as number | string | undefined,
      expiresAt: firstDef(obj.expiresAt, obj.expireAt) as number | string | null | undefined,
      changedAt: firstDef(obj.changedAt, obj.updatedAt) as number | string | undefined,
      requireRelogin,
      message: optStr(firstDef(obj.message, obj.msg)),
    };
  },

  /* ------------------------------- 概览 ------------------------------- */
  async getOverview(options?: { signal?: AbortSignal }): Promise<OverviewData> {
    const raw = await request<unknown>("/overview", { signal: options?.signal });
    return normalizeOverview(raw);
  },

  /* ------------------------------ 账号管理 ----------------------------- */
  async getAccounts(params: AccountsQuery = {}): Promise<Paginated<AccountRecord>> {
    const query = pageQuery(params);
    if (params.banned === true) query.banned = "true";
    else if (params.banned === false) query.banned = "false";
    const raw = await request<unknown>("/accounts", { params: query });
    return normalizePaged(raw, normalizeAccountRecord, params.page ?? 1, params.pageSize ?? 20);
  },

  async setAccountBan(
    username: string,
    payload: BanPayload
  ): Promise<AccountRecord | null> {
    const raw = await request<unknown>(`/accounts/${encodeURIComponent(username)}/ban`, {
      method: "POST",
      body: { banned: payload.banned, reason: payload.reason ?? "" },
    });
    const obj: Dict = isObj(raw) ? raw : {};
    const accountRaw = firstDef(obj.account, raw);
    return looksLikeAccount(accountRaw) ? normalizeAccountRecord(accountRaw) : null;
  },

  async resetAccountPassword(
    username: string,
    payload: ResetPasswordPayload = {}
  ): Promise<ResetPasswordResult> {
    const raw = await request<unknown>(
      `/accounts/${encodeURIComponent(username)}/reset-password`,
      {
        method: "POST",
        body: payload.password ? { password: payload.password } : {},
      }
    );
    const obj: Dict = isObj(raw) ? raw : {};
    return {
      username: str(firstDef(obj.username, username), username),
      userId: optNum(firstDef(obj.userId, obj.uid)),
      password: optStr(firstDef(obj.password, obj.newPassword, obj.tempPassword)),
      generated: optBool(obj.generated),
      message: optStr(firstDef(obj.message, obj.msg)),
    };
  },

  /* ------------------------------ 角色管理 ----------------------------- */
  async getPlayers(
    params: PageQuery & {
      online?: boolean | null;
      sort?: string;
      order?: "asc" | "desc";
    } = {}
  ): Promise<Paginated<PlayerSummary>> {
    const query = pageQuery(params);
    if (params.online === true) query.online = "true";
    else if (params.online === false) query.online = "false";
    if (params.sort) query.sort = params.sort;
    if (params.order) query.order = params.order;
    const raw = await request<unknown>("/players", { params: query });
    return normalizePaged(raw, normalizePlayerSummary, params.page ?? 1, params.pageSize ?? 20);
  },

  async getPlayer(roleId: number | string): Promise<PlayerDetail> {
    const raw = await request<unknown>(`/players/${encodeURIComponent(String(roleId))}`);
    return normalizePlayerDetail(raw);
  },

  async updatePlayer(
    roleId: number | string,
    payload: PlayerUpdatePayload
  ): Promise<PlayerUpdateResult> {
    const raw = await request<unknown>(`/players/${encodeURIComponent(String(roleId))}`, {
      method: "PATCH",
      body: payload,
    });
    const obj: Dict = isObj(raw) ? raw : {};
    const updatedRaw = obj.updated;
    const updated: FieldChange[] = Array.isArray(updatedRaw)
      ? updatedRaw.map((u) => {
          const o = isObj(u) ? u : {};
          return { field: str(o.field), from: o.from, to: o.to };
        })
      : [];
    return {
      roleId: num(firstDef(obj.roleId, roleId)),
      saveKey: optStr(obj.saveKey),
      player: isObj(obj.player) ? normalizePlayerSummary(obj.player) : null,
      updated,
      online: optBool(obj.online),
    };
  },

  async grantToPlayer(
    roleId: number | string,
    payload: GrantPayload
  ): Promise<GrantResult> {
    const raw = await request<unknown>(
      `/players/${encodeURIComponent(String(roleId))}/grant`,
      { method: "POST", body: payload }
    );
    const obj: Dict = isObj(raw) ? raw : {};
    const grantedRaw = firstDef(obj.granted, obj.entries, obj.items);
    const granted: GrantEntry[] = Array.isArray(grantedRaw)
      ? grantedRaw.map((g) => {
          const o = isObj(g) ? g : {};
          return {
            id: str(firstDef(o.id, o.itemId, o.cfgId)),
            count: num(o.count),
            name: optStr(firstDef(o.name, o.itemName)),
            balance: optNum(firstDef(o.balance, o.total, o.after, o.newCount)),
          };
        })
      : [];
    return {
      roleId: num(firstDef(obj.roleId, roleId)),
      saveKey: optStr(obj.saveKey),
      granted,
      currencies: normalizeItemsMap(firstDef(obj.currencies, obj.items)),
      items: obj.items,
      online: optBool(obj.online),
    };
  },

  async kickPlayer(
    roleId: number | string,
    payload?: KickPayload
  ): Promise<KickResult> {
    const raw = await request<unknown>(
      `/players/${encodeURIComponent(String(roleId))}/kick`,
      {
        method: "POST",
        body: payload?.reason ? { reason: payload.reason } : {},
      }
    );
    const obj: Dict = isObj(raw) ? raw : {};
    return {
      roleId: num(firstDef(obj.roleId, roleId)),
      kicked: bool(firstDef(obj.kicked, obj.success, true), true),
      online: bool(firstDef(obj.online, false), false),
      message: optStr(firstDef(obj.message, obj.msg)),
    };
  },

  /* --------------------------- 邮件与全服公告 --------------------------- */
  async sendMail(payload: SendMailPayload): Promise<SendMailResult> {
    const raw = await request<unknown>("/mail/send", { method: "POST", body: payload });
    const obj: Dict = isObj(raw) ? raw : {};
    const failedRaw = obj.failed;
    let failed: MailSendFailure[] = [];
    if (Array.isArray(failedRaw)) {
      failed = failedRaw.map((f) => {
        if (isObj(f)) {
          return {
            roleId: num(firstDef(f.roleId, f.id)),
            error: str(firstDef(f.error, f.message, f.reason), "发送失败"),
          };
        }
        return { roleId: 0, error: String(f) };
      });
    }
    return {
      sent: num(firstDef(obj.sent, obj.count, obj.recipients, 0)),
      totalTargets: num(firstDef(obj.totalTargets, obj.total, obj.sent, 0)),
      failed,
      message: optStr(firstDef(obj.message, obj.msg)),
    };
  },

  async sendBroadcast(payload: BroadcastPayload): Promise<BroadcastResult> {
    const raw = await request<unknown>("/broadcast", { method: "POST", body: payload });
    const obj: Dict = isObj(raw) ? raw : {};
    return {
      messageId: optNum(firstDef(obj.messageId, obj.id)) ?? null,
      content: str(firstDef(obj.content, payload.content)),
      senderName: str(firstDef(obj.senderName, payload.senderName), "系统公告"),
      channelId: str(firstDef(obj.channelId, payload.channelId), "C1_serverId_1"),
      onlineNotified: num(
        firstDef(obj.onlineNotified, obj.onlineCount, obj.notified, obj.sent, 0)
      ),
      timestamp: num(firstDef(obj.timestamp, obj.time, Date.now())),
      message: optStr(firstDef(obj.message, obj.msg)),
    };
  },

  /* ------------------------------ 仙盟管理 ----------------------------- */
  async getGuilds(params: PageQuery = {}): Promise<Paginated<GuildSummary>> {
    const raw = await request<unknown>("/guilds", { params: pageQuery(params) });
    return normalizePaged(raw, normalizeGuildSummary, params.page ?? 1, params.pageSize ?? 20);
  },

  async getGuild(guildId: number | string): Promise<GuildDetail> {
    const raw = await request<unknown>(`/guilds/${encodeURIComponent(String(guildId))}`);
    return normalizeGuildDetail(raw);
  },

  async updateGuild(
    guildId: number | string,
    payload: GuildUpdatePayload
  ): Promise<GuildDetail | null> {
    const raw = await request<unknown>(`/guilds/${encodeURIComponent(String(guildId))}`, {
      method: "PATCH",
      body: payload,
    });
    return looksLikeGuild(raw) ? normalizeGuildDetail(raw) : null;
  },

  async deleteGuild(guildId: number | string): Promise<DeleteGuildResult> {
    const raw = await request<unknown>(`/guilds/${encodeURIComponent(String(guildId))}`, {
      method: "DELETE",
    });
    const obj: Dict = isObj(raw) ? raw : {};
    const done = bool(firstDef(obj.deleted, obj.disbanded, obj.success, true), true);
    return {
      guildId: (firstDef(obj.guildId, guildId) as number | string) ?? guildId,
      name: optStr(obj.name),
      deleted: done,
      disbanded: done,
    };
  },

  /* ----------------------------- 聊天与日志 ---------------------------- */
  async getChatLogs(params: ChatQuery = {}): Promise<ChatLogsResponse> {
    const query = pageQuery({
      page: params.page,
      pageSize: params.pageSize,
      search: params.keyword,
    });
    if (params.channel) query.channel = params.channel;
    if (params.senderUserId !== undefined && params.senderUserId !== null) {
      query.senderUserId = params.senderUserId;
    }
    const raw = await request<unknown>("/chat", { params: query });
    const paged = normalizePaged(raw, normalizeChatMessage, params.page ?? 1, params.pageSize ?? 20);
    const root: Dict = isObj(raw) ? raw : {};
    const channelsRaw = root.channels;
    const channels: ChatChannel[] = Array.isArray(channelsRaw)
      ? channelsRaw.map(normalizeChatChannel)
      : [];
    return { ...paged, channels };
  },

  async deleteChatLog(id: number | string): Promise<DeleteChatResult> {
    const raw = await request<unknown>(`/chat/${encodeURIComponent(String(id))}`, {
      method: "DELETE",
    });
    const obj: Dict = isObj(raw) ? raw : {};
    return {
      messageId: optNum(firstDef(obj.messageId, typeof id === "number" ? id : undefined)),
      deleted: bool(firstDef(obj.deleted, obj.success, true), true),
      message: optStr(firstDef(obj.message, obj.msg)),
    };
  },

  async getLogs(params: RequestLogQuery = {}): Promise<RequestLogsResponse> {
    const query: Record<string, QueryValue> = { limit: params.limit ?? 100 };
    if (params.offset !== undefined && params.offset !== null) query.offset = params.offset;
    if (params.dir) query.dir = params.dir;
    if (params.req && params.req.trim()) query.req = params.req.trim();
    if (params.roleId !== undefined && params.roleId !== "") query.roleId = params.roleId;
    if (params.keyword && params.keyword.trim()) query.keyword = params.keyword.trim();

    const raw = await request<unknown>("/logs", { params: query });
    const root: Dict = isObj(raw) ? raw : {};
    const limit = num(firstDef(root.limit, params.limit), params.limit ?? 100);
    const safeLimit = Math.max(1, limit);
    const offset = num(firstDef(root.offset, params.offset), params.offset ?? 0);
    const itemsRaw = firstDef(root.items, root.logs, root.entries, root.list);
    const items = Array.isArray(itemsRaw)
      ? itemsRaw.map((item, i) => normalizeRequestLogEntry(item, offset + i))
      : [];
    const total = num(firstDef(root.total, items.length), items.length);
    return {
      items,
      total,
      page: Math.floor(offset / safeLimit) + 1,
      pageSize: safeLimit,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
      offset,
      limit: safeLimit,
      hasMore: bool(firstDef(root.hasMore), offset + items.length < total),
      scanned: optNum(firstDef(root.scanned, root.scannedLines)),
      fileSize: optNum(root.fileSize),
    };
  },

  /* --------------------------- 配置 / 世界状态 -------------------------- */
  async getConfig(): Promise<ServerConfigInfo> {
    const raw = await request<unknown>("/config");
    const obj: Dict = isObj(raw) ? raw : {};
    return { ...obj, raw: obj } as ServerConfigInfo;
  },

  async getWorld(): Promise<WorldStateInfo> {
    const raw = await request<unknown>("/world");
    const obj: Dict = isObj(raw) ? raw : {};
    const state = isObj(obj.state) ? obj.state : null;
    return { ...obj, state, raw: state ?? obj } as WorldStateInfo;
  },

  async getTables(): Promise<ConfigTableInfo[]> {
    const raw = await request<unknown>("/tables");
    const root: Dict = isObj(raw) ? raw : {};
    const listRaw = Array.isArray(raw) ? raw : firstDef(root.items, root.tables, root.list);
    if (!Array.isArray(listRaw)) return [];
    return listRaw
      .map((item): ConfigTableInfo | null => {
        if (typeof item === "string") {
          return { name: item, label: item.replace(/\.json$/i, ""), fileName: item };
        }
        if (!isObj(item)) return null;
        const name = str(firstDef(item.name, item.table, item.file));
        if (!name) return null;
        const file = optStr(firstDef(item.file, item.fileName));
        const bytes = optNum(firstDef(item.bytes, item.size));
        return {
          name,
          label: optStr(firstDef(item.label, item.title)) ?? name.replace(/\.json$/i, ""),
          file,
          fileName: file,
          bytes,
          size: bytes,
          modifiedAt: optNum(firstDef(item.modifiedAt, item.mtimeMs)),
          rowCount: optNum(item.rowCount),
        };
      })
      .filter((x): x is ConfigTableInfo => x !== null);
  },

  async getTable(
    name: string,
    params: ConfigTableQuery = {}
  ): Promise<ConfigTableData> {
    const query = pageQuery(params);
    if (params.id !== undefined && params.id !== "") query.id = params.id;
    const raw = await request<unknown>(`/tables/${encodeURIComponent(name)}`, {
      params: query,
    });
    const root: Dict = isObj(raw) ? raw : {};
    const rowsRaw = Array.isArray(raw)
      ? raw
      : firstDef(root.rows, root.items, root.list, root.records);
    const rows: Array<Record<string, unknown>> = Array.isArray(rowsRaw)
      ? rowsRaw.map((r) => (isObj(r) ? (r as Record<string, unknown>) : { value: r }))
      : [];
    let columns: string[] = Array.isArray(root.columns)
      ? root.columns.map((c) => str(c))
      : [];
    if (columns.length === 0) {
      const colSet = new Set<string>();
      rows.slice(0, 100).forEach((r) => Object.keys(r).forEach((k) => colSet.add(k)));
      columns = Array.from(colSet);
    }
    const total = num(firstDef(root.total, root.totalCount), rows.length);
    const page = num(firstDef(root.page), params.page ?? 1);
    const pageSize = num(firstDef(root.pageSize), params.pageSize ?? 20);
    const safeSize = Math.max(1, pageSize);
    return {
      name: str(firstDef(root.name, root.table), name),
      columns,
      rows,
      total,
      page,
      pageSize: safeSize,
      totalPages: num(
        firstDef(root.totalPages),
        Math.max(1, Math.ceil(Math.max(total, rows.length) / safeSize))
      ),
    };
  },
};

/* --------------------------- 辅助形状判断 --------------------------- */

function looksLikeAccount(raw: unknown): boolean {
  if (!isObj(raw)) return false;
  return "username" in raw || ("userId" in raw && "banned" in raw);
}

function looksLikeGuild(raw: unknown): boolean {
  if (!isObj(raw)) return false;
  return "id" in raw || "guildId" in raw || isObj(raw.guild);
}

export {
  normalizeOverview,
  normalizePlayerDetail,
  normalizePlayerSummary,
  normalizeGuildDetail,
  normalizeAccountRecord,
};
export type { MailAttachment };
