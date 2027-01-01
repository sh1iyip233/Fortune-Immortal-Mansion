/**
 * 造化仙府 · 仙途管理后台 —— 统一类型定义
 *
 * 与后端 `/api/admin/*` 契约（backend-api #6）逐字段对齐；`@/lib/api` 在请求层
 * 自动解包 `{ ok: true, data }` 并归一化少数别名，业务页面直接消费下列结构即可。
 * 所有时间字段均为毫秒时间戳（number）。
 */

/* -------------------------------------------------------------------------- */
/*                                  通用                                     */
/* -------------------------------------------------------------------------- */

export interface ApiEnvelope<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PageQuery {
  page?: number;
  pageSize?: number;
  /** 关键词搜索（后端 query 参数名 `q`） */
  search?: string;
}

/* -------------------------------------------------------------------------- */
/*                              认证 / 管理员                                */
/* -------------------------------------------------------------------------- */

export interface AdminUser {
  username: string;
  displayName?: string;
  role?: string;
  createdAt?: number | string;
  expiresAt?: number | string;
  lastLoginAt?: number | string | null;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  username: string;
  expiresAt?: number | string | null;
  user: AdminUser;
}

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
  confirmPassword?: string;
}

export interface ChangePasswordResult {
  username?: string;
  token?: string;
  createdAt?: number | string;
  expiresAt?: number | string | null;
  changedAt?: number | string;
  requireRelogin: boolean;
  message?: string;
}

/* -------------------------------------------------------------------------- */
/*                              总览 / 仪表盘                                */
/* -------------------------------------------------------------------------- */

export interface MemoryInfo {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
  rssMB?: number;
  heapTotalMB?: number;
  heapUsedMB?: number;
}

export interface ServerInfo {
  status: "online" | "offline";
  startedAt?: number;
  uptimeSec: number;
  uptimeMs: number;
  nodeVersion: string;
  pid?: number;
  port?: number;
  host?: string;
  panelPort?: number;
  memory: MemoryInfo;
  onlineClients?: number;
}

export interface OverviewStats {
  onlinePlayers: number;
  totalAccounts: number;
  /** 角色存档总数（后端字段名 totalPlayers） */
  totalRoles: number;
  totalPlayers: number;
  totalGuilds: number;
  chatMessages: number;
  onlineChatSessions: number;
}

export interface OnlinePlayer {
  roleId: number;
  userId?: number;
  username?: string;
  name: string;
  level: number;
  realm: number;
  realmName?: string;
  combatPower: number;
  vipLevel: number;
  serverId: number;
  saveKey?: string;
  connectedAt?: number;
  lastActiveAt?: number;
  onlineMs?: number;
  isOnline: boolean;
}

export interface TrendPoint {
  /** 横轴标签（如 "14:05"） */
  label: string;
  /** 毫秒时间戳 */
  timestamp?: number;
  /** 该时段活跃/在线玩家数（后端 activePlayers） */
  online: number;
  /** 该时段请求数 */
  requests: number;
}

export interface RequestStats {
  total: number;
  totalRequests: number;
  today: number;
  c2s: number;
  s2c: number;
  topMessages: Array<{ name: string; count: number }>;
  scannedLines: number;
}

export interface RealmDistributionItem {
  realm: number;
  name: string;
  count: number;
}

export interface VipDistributionItem {
  level: number;
  count: number;
}

export interface DistributionData {
  realms: RealmDistributionItem[];
  vipLevels: VipDistributionItem[];
}

export interface OverviewData {
  server: ServerInfo;
  stats: OverviewStats;
  onlinePlayers: OnlinePlayer[];
  /** 近时段活跃趋势点（来自 activityTrend.points） */
  trend: TrendPoint[];
  trendIntervalMinutes: number;
  trendWindowMinutes: number;
  distribution: DistributionData;
  requestStats: RequestStats;
  generatedAt?: string;
}

/* -------------------------------------------------------------------------- */
/*                            账号与角色管理                                 */
/* -------------------------------------------------------------------------- */

export interface AccountBrief {
  userId?: number;
  username?: string;
  nickname?: string;
  createdAt?: number | null;
  lastLoginAt?: number | null;
  banned?: boolean;
  banReason?: string | null;
}

export interface PlayerSummary {
  roleId: number;
  userId?: number;
  saveKey?: string;
  serverId: number;
  username?: string;
  account: AccountBrief | null;
  name: string;
  level: number;
  realm: number;
  realmName?: string;
  combatPower: number;
  vipLevel: number;
  vipExp?: number;
  /** 货币 / 资源映射：{"1":通宝,"2":灵玉,"3":灵石,"4":灵木,"6":兽骨,"15":体力,"57":陨铁,"40":仙尊经验} */
  currencies: Record<string, number>;
  online: boolean;
  guildId?: number;
  guildName?: string;
  banned: boolean;
  banReason?: string | null;
  lastLogin?: number | null;
  lastOffline?: number | null;
  lastActiveAt?: number | null;
  createdAt?: number | null;
  mailCount?: number;
  buildingCount?: number;
  fairyCount?: number;
  petCount?: number;
  apprenticeCount?: number;
}

export interface InventoryItem {
  id: string;
  count: number;
  name?: string;
  icon?: string;
  type?: number;
}

export interface BuildingInfo {
  id: string;
  name?: string;
  level: number;
  upgradeEnd?: number;
  lastCollect?: number;
  fairiesCount?: number;
  apprenticesCount?: number;
}

export interface RealmInfo {
  level?: number;
  name?: string;
  realm?: number;
  exp?: number;
}

export interface VipInfo {
  level: number;
  exp?: number;
  signCount?: number;
  endTimeMs?: number;
}

export interface PlayerGuildBrief {
  id?: number;
  name?: string;
  level?: number;
  notice?: string;
  position?: number;
}

export interface PlayerDetail extends PlayerSummary {
  profile?: Record<string, unknown>;
  /** 背包物品（来自存档 items 数组） */
  inventory: InventoryItem[];
  buildings: BuildingInfo[];
  realmInfo: RealmInfo | null;
  vipInfo: VipInfo | null;
  fairies: unknown[];
  gears: unknown[];
  artifacts: unknown[];
  pets: unknown[];
  apprentices: unknown[];
  guild: PlayerGuildBrief | null;
  mailCount: number;
  /** 原始角色存档对象（完整 JSON） */
  rawSave: Record<string, unknown> | null;
  /** 原始角色存档格式化后的 JSON 字符串 */
  rawSaveJson: string;
}

export interface PlayerUpdatePayload {
  name?: string;
  level?: number;
  realm?: number;
  vipLevel?: number;
  banned?: boolean;
  banReason?: string;
  /** 带符号增减：{"2": +1000, "3": -200}，结果最低为 0 */
  currencyDeltas?: Record<string, number>;
}

export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

export interface PlayerUpdateResult {
  roleId: number;
  saveKey?: string;
  player: PlayerSummary | null;
  updated: FieldChange[];
  online?: boolean;
}

export interface GrantEntry {
  id: string;
  count: number;
  name?: string;
  balance?: number;
}

export interface GrantPayload {
  /** 物品发放：支持数组或 map（如 { "3": 1000 }） */
  items?: GrantEntry[] | Record<string, number>;
  /** 货币发放：支持数组或 map（如 { "2": 500 }） */
  currencies?: GrantEntry[] | Record<string, number>;
  grants?: GrantEntry[];
  itemId?: string | number;
  count?: number;
  reason?: string;
}

export interface GrantResult {
  roleId: number;
  saveKey?: string;
  granted: GrantEntry[];
  currencies: Record<string, number>;
  items?: unknown;
  online?: boolean;
}

export interface KickPayload {
  reason?: string;
}

export interface KickResult {
  roleId: number;
  kicked: boolean;
  online: boolean;
  message?: string;
}

export interface AccountRoleBrief {
  roleId: number;
  serverId?: number;
  saveKey?: string;
  name: string;
  level: number;
  realm: number;
  realmName?: string;
  combatPower: number;
  vipLevel?: number;
  online: boolean;
  lastLogin?: number | null;
}

export interface AccountRecord {
  userId: number;
  username: string;
  nickname?: string;
  createdAt?: number | null;
  lastLoginAt?: number | null;
  banned: boolean;
  banReason?: string | null;
  bannedAt?: number | null;
  roleCount: number;
  roles: AccountRoleBrief[];
}

export interface AccountsQuery extends PageQuery {
  banned?: boolean;
}

export interface BanPayload {
  banned: boolean;
  reason?: string;
}

export interface ResetPasswordPayload {
  /** 留空则由服务端生成随机密码 */
  password?: string;
}

export interface ResetPasswordResult {
  username: string;
  userId?: number;
  password?: string;
  generated?: boolean;
  message?: string;
}

/* -------------------------------------------------------------------------- */
/*                             邮件与全服公告                                */
/* -------------------------------------------------------------------------- */

export interface MailAttachment {
  id: string;
  count: number;
  name?: string;
}

export interface SendMailPayload {
  /** all = 全服角色；roles = 指定角色 */
  target?: "all" | "roles";
  all?: boolean;
  roleIds?: number[];
  title: string;
  content: string;
  senderName?: string;
  /** 附件：支持 [{ id, count }] 或 { "3": 1000 } */
  attachments?: MailAttachment[] | Record<string, number>;
  /** 过期天数，默认 30 */
  expireDays?: number;
}

export interface MailSendFailure {
  roleId: number;
  error: string;
}

export interface SendMailResult {
  sent: number;
  totalTargets: number;
  failed: MailSendFailure[];
  message?: string;
}

export interface BroadcastPayload {
  content: string;
  /** chat = 聊天频道；marquee = 跑马灯公告；both = 两者（默认） */
  type?: "chat" | "marquee" | "both";
  /** 默认 C1_serverId_1 */
  channelId?: string;
  senderName?: string;
}

export interface BroadcastResult {
  messageId: number | null;
  content: string;
  senderName: string;
  channelId: string;
  onlineNotified: number;
  timestamp: number;
  message?: string;
}

/* -------------------------------------------------------------------------- */
/*                                仙盟管理                                   */
/* -------------------------------------------------------------------------- */

export interface GuildSummary {
  id: number;
  name: string;
  simpleName?: string;
  level: number;
  exp?: number;
  funds: number;
  hallLevel?: number;
  memberCount: number;
  maxMembers?: number;
  presidentRoleId?: number;
  presidentName?: string;
  notice: string;
  innerNotice?: string;
  needApprove?: boolean;
  createTime?: number | null;
}

export interface GuildMember {
  roleId: number;
  name: string;
  position: number;
  positionName?: string;
  joinTimestamp?: number;
  combatPower: number;
  realm?: number;
  professionId?: number;
  sex?: number;
  online?: boolean;
}

export interface GuildDetail extends GuildSummary {
  members: GuildMember[];
  appliesCount?: number;
  flag?: number;
  flagColor?: number;
  joinTime?: number;
  raw?: Record<string, unknown> | null;
}

export interface GuildUpdatePayload {
  notice?: string;
  innerNotice?: string;
  level?: number;
  exp?: number;
  /** 仙盟资金（对应 hall.material） */
  funds?: number;
}

export interface DeleteGuildResult {
  guildId: number | string;
  name?: string;
  deleted: boolean;
  disbanded: boolean;
}

/* -------------------------------------------------------------------------- */
/*                            聊天监管 / 协议日志                            */
/* -------------------------------------------------------------------------- */

export interface ChatMessage {
  id: string;
  messageId?: number;
  channelId: string;
  channel: string;
  channelType?: number;
  channelLabel?: string;
  content: string;
  senderUserId?: number;
  senderRoleId?: number;
  senderName: string;
  senderGuildId?: string;
  senderGuildName?: string;
  type?: number;
  serverTime?: number;
  sendLocalTime?: number;
  sendTime?: number;
}

export interface ChatChannel {
  channelId: string;
  channelType?: number;
  label: string;
  count: number;
}

export interface ChatQuery {
  page?: number;
  pageSize?: number;
  /** 频道 ID 或频道类型 */
  channel?: string;
  keyword?: string;
  senderUserId?: number;
}

export interface ChatLogsResponse extends Paginated<ChatMessage> {
  channels: ChatChannel[];
}

export interface DeleteChatResult {
  messageId?: number;
  deleted: boolean;
  message?: string;
}

export interface RequestLogEntry {
  index?: number;
  time: number;
  dir: string;
  req: string;
  res?: string;
  roleId?: number;
  userId?: number;
  msgName?: string;
  body?: unknown;
  raw?: string;
}

export interface RequestLogQuery {
  /** 默认 100，最大 1000 */
  limit?: number;
  offset?: number;
  dir?: "c2s" | "s2c" | string;
  req?: string;
  roleId?: number | string;
  keyword?: string;
}

export interface RequestLogsResponse extends Paginated<RequestLogEntry> {
  offset: number;
  limit: number;
  hasMore: boolean;
  scanned?: number;
  fileSize?: number;
}

/* -------------------------------------------------------------------------- */
/*                            配置表 / 世界状态                              */
/* -------------------------------------------------------------------------- */

export interface ServerConfigInfo {
  configFile?: string;
  configLocalExists?: boolean;
  configSources?: unknown;
  /** 脱敏后的 config.json */
  rawConfig?: Record<string, unknown> | null;
  /** 生效配置：port / host / panelPort / 各类目录路径 */
  effective?: Record<string, unknown>;
  /** 运行时：nodeVersion / platform / arch / pid */
  runtime?: Record<string, unknown>;
  raw?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface WorldStateInfo {
  path?: string;
  updatedAt?: number | string | null;
  summary?: Record<string, unknown> | null;
  /** world_state.json 完整对象 */
  state?: Record<string, unknown> | null;
  raw?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface ConfigTableInfo {
  name: string;
  file?: string;
  fileName?: string;
  bytes?: number;
  size?: number;
  modifiedAt?: number;
  rowCount?: number;
  label?: string;
}

export interface ConfigTableQuery extends PageQuery {
  /** 按主键 id 精确查找 */
  id?: string | number;
}

export interface ConfigTableData {
  name: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type ConfigRow = Record<string, unknown>;
