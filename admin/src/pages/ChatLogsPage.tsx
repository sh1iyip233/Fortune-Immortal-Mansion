import * as React from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronRight,
  FileJson,
  Filter,
  Hash,
  MessageSquareText,
  RefreshCw,
  Search,
  Trash2,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";

import { apiRequest, getErrorMessage } from "@/lib/api";
import { cn, formatBytes, formatTimestamp } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  JsonViewer,
  PageHeader,
  PaginationBar,
  TableSkeleton,
  useDebouncedValue,
} from "@/components/features/shared";
import { CHANNEL_TYPE_LABELS } from "@/components/features/game";
import type {
  ChatChannelOption,
  ChatResponse,
  ChatRow,
  LogRow,
  LogsResponse,
} from "@/components/features/types";

const CHAT_PAGE_SIZE = 20;

export default function ChatLogsPage() {
  return (
    <div>
      <PageHeader
        icon={MessageSquareText}
        title="聊天与日志"
        description="监管游戏内聊天频道消息并删除违规内容，同时检视协议层 requests.jsonl 请求日志。"
      />

      <Tabs defaultValue="chat">
        <TabsList className="mb-4">
          <TabsTrigger value="chat" className="gap-1.5">
            <MessageSquareText className="size-4" />
            聊天记录
          </TabsTrigger>
          <TabsTrigger value="logs" className="gap-1.5">
            <FileJson className="size-4" />
            请求日志
            <span className="text-muted-foreground font-mono text-[10px]">requests.jsonl</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="chat">
          <ChatPanel />
        </TabsContent>
        <TabsContent value="logs">
          <LogsPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ========================================================================== */
/*                                 聊天记录                                   */
/* ========================================================================== */

function channelLabelOf(m: ChatRow): string {
  if (m.channelLabel) return m.channelLabel;
  const byType = m.channelType !== undefined ? CHANNEL_TYPE_LABELS[m.channelType] : undefined;
  if (byType) return byType;
  if (m.channelType === 1) return "世界";
  if (m.channelType === 2) return "仙盟";
  if (m.channelType === 3) return "群聊";
  return m.channelId || "未知频道";
}

function ChatPanel() {
  const [query, setQuery] = React.useState("");
  const debouncedQuery = useDebouncedValue(query.trim(), 350);
  const [channel, setChannel] = React.useState("all");
  const [page, setPage] = React.useState(1);
  const [reloadKey, setReloadKey] = React.useState(0);

  const [data, setData] = React.useState<ChatResponse | null>(null);
  const [channels, setChannels] = React.useState<ChatChannelOption[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");

  const [deleteTarget, setDeleteTarget] = React.useState<ChatRow | null>(null);
  const [deleting, setDeleting] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiRequest<ChatResponse>("/chat", {
        params: {
          page,
          pageSize: CHAT_PAGE_SIZE,
          q: debouncedQuery || undefined,
          channel: channel === "all" ? undefined : channel,
        },
      });
      const respChannels = Array.isArray(res.channels) ? res.channels : [];
      setChannels((prev) => {
        if (respChannels.length > 0) return respChannels;
        return prev;
      });
      setData({
        items: Array.isArray(res.items) ? res.items : [],
        total: Number(res.total) || 0,
        page: Number(res.page) || page,
        pageSize: Number(res.pageSize) || CHAT_PAGE_SIZE,
        totalPages: Number(res.totalPages) || 1,
      });
    } catch (e) {
      setError(getErrorMessage(e, "加载聊天记录失败"));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [page, debouncedQuery, channel]);

  React.useEffect(() => {
    void load();
  }, [load, reloadKey]);

  React.useEffect(() => {
    setPage(1);
  }, [debouncedQuery, channel]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiRequest(`/chat/${encodeURIComponent(String(deleteTarget.messageId))}`, {
        method: "DELETE",
      });
      toast.success(`已删除消息 #${deleteTarget.messageId}`);
      setDeleteTarget(null);
      setReloadKey((k) => k + 1);
    } catch (e) {
      toast.error(getErrorMessage(e, "删除聊天记录失败"));
    } finally {
      setDeleting(false);
    }
  };

  const rows = data?.items ?? [];
  const hasFilter = Boolean(debouncedQuery) || channel !== "all";

  return (
    <Card className="overflow-hidden">
      <CardHeader className="gap-3 border-b">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <MessageSquareText className="size-4" />
              聊天频道消息
            </CardTitle>
            <CardDescription>
              数据来源 data/chat.json；可按频道筛选、关键词搜索，并对违规消息执行删除。
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-56">
              <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
              <Input
                className="pl-8"
                placeholder="搜索发言内容 / 发送者…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <Select value={channel} onValueChange={setChannel}>
              <SelectTrigger className="w-[190px]">
                <SelectValue placeholder="筛选频道" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部频道</SelectItem>
                {channels.map((ch) => (
                  <SelectItem key={`${ch.channelType}-${ch.channelId}`} value={ch.channelId}>
                    {ch.label}（{ch.count}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="icon"
              onClick={() => setReloadKey((k) => k + 1)}
              disabled={loading}
              aria-label="刷新聊天记录"
              title="刷新"
            >
              <RefreshCw className={cn("size-4", loading && "animate-spin")} />
            </Button>
          </div>
        </div>
        {channels.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground text-[11px]">频道分布：</span>
            <button
              type="button"
              onClick={() => setChannel("all")}
              className={cn(
                "rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                channel === "all"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "hover:bg-muted"
              )}
            >
              全部
            </button>
            {channels.map((ch) => (
              <button
                key={`chip-${ch.channelType}-${ch.channelId}`}
                type="button"
                onClick={() => setChannel(ch.channelId)}
                className={cn(
                  "rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                  channel === ch.channelId
                    ? "border-primary bg-primary text-primary-foreground"
                    : "hover:bg-muted"
                )}
                title={ch.channelId}
              >
                {ch.label} <span className="opacity-70">({ch.count})</span>
              </button>
            ))}
          </div>
        ) : null}
      </CardHeader>

      <CardContent className="p-0">
        {error ? (
          <div className="p-4">
            <ErrorBanner message={error} onRetry={() => setReloadKey((k) => k + 1)} />
          </div>
        ) : loading && !data ? (
          <TableSkeleton rows={10} cols={5} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={MessageSquareText}
            title="没有找到聊天记录"
            description={
              hasFilter
                ? "可尝试清空关键词或切换频道后重试。"
                : "玩家尚未在游戏内发送聊天消息。"
            }
          >
            {hasFilter ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setChannel("all");
                  setPage(1);
                }}
              >
                清空筛选条件
              </Button>
            ) : null}
          </EmptyState>
        ) : (
          <div className={cn("relative", loading && "opacity-60 transition-opacity")}>
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className="w-[160px]">发送时间</TableHead>
                  <TableHead className="w-[110px]">频道</TableHead>
                  <TableHead className="min-w-[170px]">发送者</TableHead>
                  <TableHead className="min-w-[300px]">消息内容</TableHead>
                  <TableHead className="w-[90px] text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((m) => (
                  <TableRow key={m.messageId}>
                    <TableCell className="text-muted-foreground font-mono text-xs">
                      {formatTimestamp(m.serverTime ?? m.sendLocalTime)}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          m.channelType === 1
                            ? "info"
                            : m.channelType === 2
                              ? "gold"
                              : "outline"
                        }
                        title={m.channelId}
                      >
                        {channelLabelOf(m)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <div className="bg-muted flex size-7 shrink-0 items-center justify-center rounded-full border">
                          <UserRound className="size-3.5" />
                        </div>
                        <div className="min-w-0">
                          <p className="max-w-[150px] truncate text-sm font-medium">
                            {m.senderName || "未知玩家"}
                          </p>
                          <p className="text-muted-foreground font-mono text-[11px]">
                            UID {m.senderUserId ?? "—"}
                            {m.senderGuildName ? ` · ${m.senderGuildName}` : ""}
                          </p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <p className="max-w-[520px] text-sm leading-relaxed break-words whitespace-pre-wrap">
                        {m.content || <span className="text-muted-foreground">（空消息）</span>}
                      </p>
                      <p className="text-muted-foreground mt-0.5 font-mono text-[10px]">
                        #{m.messageId} · {m.channelId}
                      </p>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setDeleteTarget(m)}
                      >
                        <Trash2 className="size-3.5" />
                        删除
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {data ? (
              <PaginationBar
                page={data.page}
                pageSize={data.pageSize}
                total={data.total}
                totalPages={data.totalPages}
                onPageChange={setPage}
                disabled={loading}
              />
            ) : null}
          </div>
        )}
      </CardContent>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
        title="确认删除这条聊天消息？"
        description={
          deleteTarget ? (
            <div className="space-y-2">
              <p>
                消息 #{deleteTarget.messageId}（{channelLabelOf(deleteTarget)}）由「
                {deleteTarget.senderName}」发送：
              </p>
              <p className="bg-muted/50 max-h-24 overflow-y-auto rounded-md border px-2.5 py-1.5 text-xs break-words whitespace-pre-wrap">
                {deleteTarget.content}
              </p>
              <p className="text-muted-foreground text-xs">删除后将从聊天存档中移除且不可恢复。</p>
            </div>
          ) : null
        }
        confirmLabel="确认删除"
        destructive
        loading={deleting}
        onConfirm={handleDelete}
      />
    </Card>
  );
}

/* ========================================================================== */
/*                                 请求日志                                   */
/* ========================================================================== */

interface NormalizedLog {
  index: number;
  time: number;
  dir: "c2s" | "s2c" | "";
  req: string;
  res: string;
  roleId?: number;
  id?: number;
  explicit?: boolean;
  body: unknown;
  raw: LogRow;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function extractRoleId(log: LogRow): number | undefined {
  const direct = log.roleId;
  if (typeof direct === "number" && Number.isFinite(direct)) return direct;
  const body = asRecord(log.body);
  const candidates: unknown[] = [
    body?.RoleId,
    body?.roleId,
    asRecord(body?.player)?.roleId,
    asRecord(body?.player)?.RoleId,
    asRecord(body?.RoleSimple)?.RoleId,
    direct,
  ];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}

function normalizeLog(log: LogRow, index: number): NormalizedLog {
  const t = Number(log.t ?? log.time ?? 0);
  const dirRaw = String(log.dir ?? "").toLowerCase();
  const dir = dirRaw === "c2s" || dirRaw === "s2c" ? dirRaw : "";
  const req = String(log.req ?? log.msgName ?? "");
  const res = log.res ? String(log.res) : "";
  let body: unknown = log.body;
  if (body === undefined && typeof log.raw === "string") {
    try {
      const parsed = JSON.parse(log.raw) as Record<string, unknown>;
      body = parsed?.body ?? parsed?.payload ?? parsed;
    } catch {
      body = log.raw;
    }
  }
  return {
    index,
    time: Number.isFinite(t) ? t : 0,
    dir,
    req,
    res,
    roleId: extractRoleId(log),
    id: typeof log.id === "number" ? log.id : undefined,
    explicit: typeof log.explicit === "boolean" ? log.explicit : undefined,
    body,
    raw: log,
  };
}

function previewPayload(body: unknown): string {
  if (body === undefined || body === null) return "—";
  try {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  } catch {
    return String(body);
  }
}

function LogsPanel() {
  const [dir, setDir] = React.useState<"all" | "c2s" | "s2c">("all");
  const [reqInput, setReqInput] = React.useState("");
  const [roleInput, setRoleInput] = React.useState("");
  const [keywordInput, setKeywordInput] = React.useState("");
  const [limit, setLimit] = React.useState("200");
  const [reloadKey, setReloadKey] = React.useState(0);

  const reqDebounced = useDebouncedValue(reqInput.trim(), 350);
  const roleDebounced = useDebouncedValue(roleInput.trim(), 350);
  const keywordDebounced = useDebouncedValue(keywordInput.trim(), 350);

  const [data, setData] = React.useState<LogsResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");
  const [expanded, setExpanded] = React.useState<Set<number>>(new Set());

  const load = React.useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiRequest<LogsResponse>("/logs", {
        params: {
          limit: Number(limit) || 200,
          dir: dir === "all" ? undefined : dir,
          req: reqDebounced || undefined,
          roleId: roleDebounced || undefined,
          keyword: keywordDebounced || undefined,
        },
      });
      setData({
        items: Array.isArray(res.items) ? res.items : [],
        total: Number(res.total) || 0,
        scanned: typeof res.scanned === "number" ? res.scanned : undefined,
        fileSize: typeof res.fileSize === "number" ? res.fileSize : undefined,
        hasMore: Boolean(res.hasMore),
        offset: typeof res.offset === "number" ? res.offset : undefined,
        limit: typeof res.limit === "number" ? res.limit : Number(limit) || 200,
      });
      setExpanded(new Set());
    } catch (e) {
      setError(getErrorMessage(e, "读取请求日志失败"));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [dir, reqDebounced, roleDebounced, keywordDebounced, limit]);

  React.useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const toggleRow = (index: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const logs = React.useMemo(
    () => (data?.items ?? []).map((row, idx) => normalizeLog(row, idx)),
    [data]
  );

  const hasFilter =
    dir !== "all" ||
    Boolean(reqDebounced) ||
    Boolean(roleDebounced) ||
    Boolean(keywordDebounced);

  const resetFilters = () => {
    setDir("all");
    setReqInput("");
    setRoleInput("");
    setKeywordInput("");
    setLimit("200");
  };

  return (
    <Card className="overflow-hidden">
      <CardHeader className="gap-3 border-b">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileJson className="size-4" />
              协议请求日志
            </CardTitle>
            <CardDescription>
              读取 logs/requests.jsonl（按时间倒序），支持按消息名、角色 ID、方向与关键词筛选。
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setReloadKey((k) => k + 1)}
            disabled={loading}
          >
            <RefreshCw className={cn("size-4", loading && "animate-spin")} />
            刷新日志
          </Button>
        </div>

        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative">
            <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
            <Input
              className="h-9 pl-8 text-xs"
              placeholder="消息名，如 CSLogin"
              value={reqInput}
              onChange={(e) => setReqInput(e.target.value)}
              aria-label="消息名筛选"
            />
          </div>
          <div className="relative">
            <UserRound className="text-muted-foreground absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
            <Input
              className="h-9 pl-8 text-xs"
              placeholder="角色 ID"
              inputMode="numeric"
              value={roleInput}
              onChange={(e) => setRoleInput(e.target.value.replace(/[^\d]/g, ""))}
              aria-label="角色 ID 筛选"
            />
          </div>
          <div className="relative">
            <Filter className="text-muted-foreground absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
            <Input
              className="h-9 pl-8 text-xs"
              placeholder="Payload 关键词"
              value={keywordInput}
              onChange={(e) => setKeywordInput(e.target.value)}
              aria-label="关键词筛选"
            />
          </div>
          <Select value={dir} onValueChange={(v) => setDir(v as typeof dir)}>
            <SelectTrigger className="h-9 w-full">
              <SelectValue placeholder="方向" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部方向</SelectItem>
              <SelectItem value="c2s">c2s · 客户端 → 服务端</SelectItem>
              <SelectItem value="s2c">s2c · 服务端 → 客户端</SelectItem>
            </SelectContent>
          </Select>
          <Select value={limit} onValueChange={setLimit}>
            <SelectTrigger className="h-9 w-full">
              <SelectValue placeholder="条数" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="100">最近 100 条</SelectItem>
              <SelectItem value="200">最近 200 条</SelectItem>
              <SelectItem value="500">最近 500 条</SelectItem>
              <SelectItem value="1000">最近 1000 条</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {data ? (
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
            <span>
              匹配{" "}
              <strong className="text-foreground">
                {data.total < 0 ? `${logs.length}+` : data.total}
              </strong>{" "}
              条{data.total < 0 ? "（未完全统计）" : ""}
            </span>
            <span>本次加载 {logs.length} 条</span>
            {typeof data.scanned === "number" ? <span>扫描 {data.scanned} 行</span> : null}
            {typeof data.fileSize === "number" ? (
              <span>文件大小 {formatBytes(data.fileSize)}</span>
            ) : null}
            {data.hasMore ? (
              <span className="text-amber-600 dark:text-amber-400">
                · 日志文件较大，仅展示最近 {limit} 条，可使用筛选缩小范围
              </span>
            ) : null}
          </div>
        ) : null}
      </CardHeader>

      <CardContent className="p-0">
        {error ? (
          <div className="p-4">
            <ErrorBanner message={error} onRetry={() => setReloadKey((k) => k + 1)} />
          </div>
        ) : loading && !data ? (
          <TableSkeleton rows={10} cols={5} />
        ) : logs.length === 0 ? (
          <EmptyState
            icon={FileJson}
            title="没有匹配的请求日志"
            description={
              hasFilter
                ? "请调整消息名、角色 ID、方向或关键词筛选条件。"
                : "requests.jsonl 为空或尚未产生协议日志。"
            }
          >
            {hasFilter ? (
              <Button variant="outline" size="sm" onClick={resetFilters}>
                清空筛选条件
              </Button>
            ) : null}
          </EmptyState>
        ) : (
          <div className={cn("relative", loading && "opacity-60 transition-opacity")}>
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className="w-[44px]" />
                  <TableHead className="w-[165px]">时间</TableHead>
                  <TableHead className="w-[86px]">方向</TableHead>
                  <TableHead className="min-w-[170px]">消息名</TableHead>
                  <TableHead className="w-[110px]">角色 ID</TableHead>
                  <TableHead className="min-w-[260px]">Payload 摘要</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logs.map((l) => {
                  const isOpen = expanded.has(l.index);
                  return (
                    <React.Fragment key={`${l.index}-${l.time}`}>
                      <TableRow
                        className="cursor-pointer"
                        onClick={() => toggleRow(l.index)}
                      >
                        <TableCell className="pr-0">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="size-6"
                            aria-label={isOpen ? "收起 Payload" : "展开 Payload"}
                            aria-expanded={isOpen}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleRow(l.index);
                            }}
                          >
                            <ChevronRight
                              className={cn(
                                "size-3.5 transition-transform",
                                isOpen && "rotate-90"
                              )}
                            />
                          </Button>
                        </TableCell>
                        <TableCell className="text-muted-foreground font-mono text-[11px]">
                          {formatTimestamp(l.time)}
                        </TableCell>
                        <TableCell>
                          {l.dir === "c2s" ? (
                            <Badge variant="info">
                              <ArrowUpFromLine className="size-3" />
                              c2s
                            </Badge>
                          ) : l.dir === "s2c" ? (
                            <Badge variant="success">
                              <ArrowDownToLine className="size-3" />
                              s2c
                            </Badge>
                          ) : (
                            <Badge variant="outline">{l.dir || "—"}</Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <span className="font-mono text-xs font-medium">{l.req || "—"}</span>
                          {l.res ? (
                            <span className="text-muted-foreground block font-mono text-[10px]">
                              → {l.res}
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          {l.roleId ? (
                            <span className="font-mono text-xs">{l.roleId}</span>
                          ) : (
                            <span className="text-muted-foreground text-xs">—</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <p className="text-muted-foreground max-w-[420px] truncate font-mono text-[11px]">
                            {previewPayload(l.body)}
                          </p>
                        </TableCell>
                      </TableRow>
                      {isOpen ? (
                        <TableRow className="bg-muted/20 hover:bg-muted/20">
                          <TableCell colSpan={6} className="px-4 py-3">
                            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                              <span className="text-muted-foreground">
                                行号 <span className="text-foreground font-mono">#{l.index + 1}</span>
                              </span>
                              {l.id !== undefined ? (
                                <span className="text-muted-foreground flex items-center gap-1">
                                  <Hash className="size-3" />
                                  日志 ID <span className="text-foreground font-mono">{l.id}</span>
                                </span>
                              ) : null}
                              {l.explicit !== undefined ? (
                                <span className="text-muted-foreground">
                                  explicit：
                                  <span className="text-foreground font-mono">
                                    {String(l.explicit)}
                                  </span>
                                </span>
                              ) : null}
                              <span className="text-muted-foreground">
                                方向：{l.dir || "—"} · 消息：{l.req || "—"}
                                {l.res ? ` → ${l.res}` : ""}
                              </span>
                            </div>
                            <JsonViewer
                              value={l.body ?? l.raw}
                              filename={`${l.req || "payload"}-${l.dir || "log"}.json`}
                              maxHeight={340}
                            />
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </React.Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
