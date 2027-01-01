/**
 * 造化仙府 · 管理后台业务页面使用的数据结构
 *
 * 与 `@backend-api` 的 `/api/admin/*` 返回契约一一对应（`{ ok, data }` 中的 `data`）。
 * 业务页面通过 `apiRequest` 直接消费契约字段，避免归一化层丢失业务信息。
 */

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/* ------------------------------- 角色 ---------------------------------- */

export interface PlayerAccountRef {
  userId: number;
  username: string;
  nickname?: string;
}

export interface PlayerRow {
  roleId: number;
  userId?: number;
  saveKey?: string;
  serverId?: number;
  username?: string;
  account?: PlayerAccountRef | null;
  name: string;
  level: number;
  realm: number;
  realmName?: string;
  combatPower: number;
  vipLevel: number;
  vipExp?: number;
  currencies?: Record<string, number>;
  online: boolean;
  guildId?: number;
  guildName?: string;
  banned?: boolean;
  banReason?: string;
  lastLogin?: number;
  lastOffline?: number;
  lastActiveAt?: number;
  createdAt?: number;
  mailCount?: number;
  buildingCount?: number;
  fairyCount?: number;
  petCount?: number;
  apprenticeCount?: number;
}

export interface PlayerProfile {
  roleId: number;
  name: string;
  level: number;
  realm: number;
  realmName?: string;
  sex?: number;
  professionId?: number;
  combatPower?: number;
  vipLevel?: number;
  vipExp?: number;
  createTime?: number;
  lastLogin?: number;
  lastOffline?: number;
  serverId?: number;
  guildId?: number;
  guildName?: string;
}

export interface PlayerItem {
  id: number | string;
  count: number;
  name?: string;
  _displayName?: string;
  icon?: string;
  type?: number | string;
}

export interface PlayerBuilding {
  id: number | string;
  name?: string;
  _displayName?: string;
  level: number;
  upgradeEnd?: number;
  lastCollect?: number;
  fairiesCount?: number;
  apprenticesCount?: number;
}

export interface PlayerDetailData {
  roleId: number;
  userId?: number;
  saveKey?: string;
  serverId?: number;
  online: boolean;
  account?: {
    userId: number;
    username: string;
    nickname?: string;
    createdAt?: number;
    lastLoginAt?: number;
    banned?: boolean;
    banReason?: string;
  } | null;
  profile?: PlayerProfile;
  currencies?: Record<string, number>;
  items?: PlayerItem[];
  buildings?: PlayerBuilding[];
  realm?: { level: number; name?: string };
  vip?: { level: number; exp?: number; signCount?: number; endTimeMs?: number };
  fairies?: unknown[];
  gears?: unknown[];
  artifacts?: unknown[];
  pets?: unknown[];
  apprentices?: unknown[];
  guild?: { id?: number; name?: string; level?: number; notice?: string } | null;
  mailCount?: number;
  rawSave?: Record<string, unknown> | null;
}

/* ------------------------------- 账号 ---------------------------------- */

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
  online?: boolean;
  lastLogin?: number;
}

export interface AccountRow {
  userId: number;
  username: string;
  nickname?: string;
  createdAt?: number;
  lastLoginAt?: number;
  banned: boolean;
  banReason?: string | null;
  bannedAt?: number | null;
  roleCount: number;
  roles: AccountRoleBrief[];
}

/* ------------------------------- 仙盟 ---------------------------------- */

export interface GuildRow {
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
  createTime?: number;
}

export interface GuildMemberRow {
  roleId: number;
  name: string;
  position: number;
  positionName?: string;
  joinTimestamp?: number;
  battleScore?: number;
  combatPower?: number;
  realm?: number;
  professionId?: number;
  sex?: number;
  online?: boolean;
}

export interface GuildDetailData {
  guild: GuildRow & {
    flag?: number;
    flagColor?: number;
    joinTime?: number;
    appliesCount?: number;
  };
  members: GuildMemberRow[];
}

/* ------------------------------ 聊天 / 日志 ----------------------------- */

export interface ChatRow {
  messageId: number;
  channelId: string;
  channelType: number;
  channelLabel?: string;
  content: string;
  senderUserId: number;
  senderName: string;
  senderGuildId?: string;
  senderGuildName?: string;
  type?: number;
  serverTime?: number;
  sendLocalTime?: number;
}

export interface ChatChannelOption {
  channelId: string;
  channelType: number;
  label: string;
  count: number;
}

export interface ChatResponse extends Paged<ChatRow> {
  channels?: ChatChannelOption[];
}

export interface LogRow {
  t?: number;
  time?: number;
  dir?: string;
  req?: string;
  res?: string;
  id?: number;
  explicit?: boolean;
  body?: unknown;
  raw?: string;
  [key: string]: unknown;
}

export interface LogsResponse {
  items: LogRow[];
  total: number;
  scanned?: number;
  fileSize?: number;
  hasMore?: boolean;
  offset?: number;
  limit?: number;
}

/* ---------------------------- 配置表 / 配置 / 世界 ----------------------- */

export interface ConfigTableMeta {
  name: string;
  file: string;
  bytes: number;
  modifiedAt: number;
}

export interface ConfigTableListData {
  dir: string;
  total: number;
  items: ConfigTableMeta[];
}

export interface ConfigTableData {
  name: string;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  columns: string[];
  rows: Array<Record<string, unknown>>;
}

export interface ServerConfigData {
  configFile?: string;
  configLocalExists?: boolean;
  configSources?: string[];
  rawConfig?: Record<string, unknown>;
  effective?: Record<string, unknown>;
  runtime?: {
    nodeVersion?: string;
    platform?: string;
    arch?: string;
    pid?: number;
  };
}

export interface WorldData {
  path?: string;
  updatedAt?: number;
  summary?: Record<string, unknown>;
  state?: Record<string, unknown>;
}

/* ------------------------------- 操作结果 ------------------------------- */

export interface GrantResult {
  roleId: number;
  saveKey?: string;
  granted?: Array<{ id: number | string; count: number; name?: string; balance?: number }>;
  currencies?: Record<string, number>;
  items?: unknown;
  online?: boolean;
}

export interface MailSendResult {
  sent: number;
  totalTargets?: number;
  failed?: Array<{ roleId: number; error?: string }>;
}

export interface BroadcastResult {
  messageId?: number;
  content?: string;
  senderName?: string;
  channelId?: string;
  onlineNotified?: number;
  timestamp?: number;
}
