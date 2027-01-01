import * as React from "react";
import {
  Ban,
  Building2,
  Check,
  Coins,
  Copy,
  Crown,
  Eye,
  Gift,
  KeyRound,
  Loader2,
  LogOut,
  Mail,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Swords,
  Trash2,
  UserCog,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { apiRequest, getErrorMessage } from "@/lib/api";
import {
  cn,
  copyText,
  formatCompactNumber,
  formatRelativeTime,
  formatTimestamp,
} from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import {
  ConfirmDialog,
  CollapsibleSection,
  EmptyState,
  ErrorBanner,
  JsonViewer,
  PageHeader,
  PaginationBar,
  TableSkeleton,
  useDebouncedValue,
} from "@/components/features/shared";
import { ItemPickerDialog } from "@/components/features/ItemPickerDialog";
import {
  CURRENCY_LIST,
  QUICK_GRANT_PRESETS,
  QUICK_ITEM_PRESETS,
  currencyName,
  parsePositiveInt,
} from "@/components/features/game";
import type {
  AccountRow,
  GrantResult,
  Paged,
  PlayerDetailData,
  PlayerRow,
} from "@/components/features/types";

const ROLE_PAGE_SIZE = 15;
const ACCOUNT_PAGE_SIZE = 15;

type OnlineFilter = "all" | "online" | "offline";
type BannedFilter = "all" | "banned" | "active";

interface EditForm {
  name: string;
  level: string;
  vipLevel: string;
}

interface GrantRow {
  key: number;
  kind: "currency" | "item";
  id: string;
  count: string;
  name?: string;
}

interface BanDialogState {
  open: boolean;
  account: AccountRow | null;
  banned: boolean;
  reason: string;
}

interface ResetDialogState {
  open: boolean;
  account: AccountRow | null;
  password: string;
  loading: boolean;
  result: { username: string; userId?: number; password: string; generated?: boolean } | null;
}

function roleStatusText(p: PlayerRow): string {
  if (p.banned) return p.banReason ? `已封禁：${p.banReason}` : "已封禁";
  return p.online ? "在线" : "离线";
}

function displayRealm(p: { realm?: number; realmName?: string }): string {
  if (p.realmName) return p.realmName;
  if (p.realm) return `境界 ${p.realm}`;
  return "—";
}

/* ========================================================================== */
/*                                  页面入口                                   */
/* ========================================================================== */

export default function PlayersPage() {
  const [tab, setTab] = React.useState<"roles" | "accounts">("roles");

  return (
    <div>
      <PageHeader
        icon={Users}
        title="账号与角色"
        description="检索全服角色与账号，查看存档详情、编辑基础属性、发放货币与物品，并处理封禁、改密与踢下线。"
      />

      <Tabs value={tab} onValueChange={(v) => setTab(v as "roles" | "accounts")}>
        <TabsList className="mb-4">
          <TabsTrigger value="roles" className="gap-1.5">
            <Swords className="size-4" />
            角色列表
          </TabsTrigger>
          <TabsTrigger value="accounts" className="gap-1.5">
            <UserCog className="size-4" />
            账号管理
          </TabsTrigger>
        </TabsList>

        <TabsContent value="roles">
          <RolesPanel />
        </TabsContent>
        <TabsContent value="accounts">
          <AccountsPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ========================================================================== */
/*                                 角色列表                                   */
/* ========================================================================== */

function RolesPanel() {
  const [query, setQuery] = React.useState("");
  const debouncedQuery = useDebouncedValue(query.trim(), 350);
  const [onlineFilter, setOnlineFilter] = React.useState<OnlineFilter>("all");
  const [page, setPage] = React.useState(1);
  const [reloadKey, setReloadKey] = React.useState(0);

  const [data, setData] = React.useState<Paged<PlayerRow> | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");

  const [selectedRoleId, setSelectedRoleId] = React.useState<number | null>(null);
  const [detailOpen, setDetailOpen] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiRequest<Paged<PlayerRow>>("/players", {
        params: {
          page,
          pageSize: ROLE_PAGE_SIZE,
          q: debouncedQuery || undefined,
          online:
            onlineFilter === "all" ? undefined : onlineFilter === "online" ? "true" : "false",
        },
      });
      setData({
        items: Array.isArray(res.items) ? res.items : [],
        total: Number(res.total) || 0,
        page: Number(res.page) || page,
        pageSize: Number(res.pageSize) || ROLE_PAGE_SIZE,
        totalPages: Number(res.totalPages) || 1,
      });
    } catch (e) {
      setError(getErrorMessage(e, "加载角色列表失败"));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [page, debouncedQuery, onlineFilter]);

  React.useEffect(() => {
    void load();
  }, [load, reloadKey]);

  // 筛选条件变化时回到第一页
  React.useEffect(() => {
    setPage(1);
  }, [debouncedQuery, onlineFilter]);

  const openDetail = (roleId: number) => {
    setSelectedRoleId(roleId);
    setDetailOpen(true);
  };

  const rows = data?.items ?? [];
  const hasFilter = Boolean(debouncedQuery) || onlineFilter !== "all";

  const resetFilters = () => {
    setQuery("");
    setOnlineFilter("all");
    setPage(1);
  };

  return (
    <Card className="overflow-hidden">
      <CardHeader className="gap-3 border-b">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Swords className="size-4" />
              角色存档列表
            </CardTitle>
            <CardDescription>点击任意角色行可打开详情面板，执行编辑、资源发放与踢下线。</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
              <Input
                className="pl-8"
                placeholder="搜索角色 ID / 昵称 / 账号…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <Select
              value={onlineFilter}
              onValueChange={(v) => setOnlineFilter(v as OnlineFilter)}
            >
              <SelectTrigger className="w-[130px]">
                <SelectValue placeholder="在线状态" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="online">仅在线</SelectItem>
                <SelectItem value="offline">仅离线</SelectItem>
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="icon"
              onClick={() => setReloadKey((k) => k + 1)}
              disabled={loading}
              aria-label="刷新角色列表"
              title="刷新"
            >
              <RefreshCw className={cn("size-4", loading && "animate-spin")} />
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {error ? (
          <div className="p-4">
            <ErrorBanner message={error} onRetry={() => setReloadKey((k) => k + 1)} />
          </div>
        ) : loading && !data ? (
          <TableSkeleton rows={10} cols={7} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Users}
            title="没有找到符合条件的角色"
            description={
              hasFilter
                ? "可尝试更换关键词或放宽在线状态筛选。"
                : "当前服务器尚无角色存档。"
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
                  <TableHead className="w-[110px]">角色 ID</TableHead>
                  <TableHead className="min-w-[140px]">昵称</TableHead>
                  <TableHead className="min-w-[130px]">所属账号</TableHead>
                  <TableHead className="min-w-[150px]">等级 / 境界</TableHead>
                  <TableHead className="min-w-[110px] text-right">战力</TableHead>
                  <TableHead className="w-[80px]">VIP</TableHead>
                  <TableHead className="w-[90px]">在线</TableHead>
                  <TableHead className="w-[110px] text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((p) => (
                  <TableRow
                    key={p.roleId}
                    className="cursor-pointer"
                    onClick={() => openDetail(p.roleId)}
                  >
                    <TableCell className="font-mono text-xs">{p.roleId}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="max-w-[160px] truncate font-medium">{p.name}</span>
                        {p.banned ? (
                          <Badge variant="destructive" className="text-[10px]">
                            封禁
                          </Badge>
                        ) : null}
                      </div>
                      {p.guildName ? (
                        <p className="text-muted-foreground mt-0.5 flex items-center gap-1 text-[11px]">
                          <Crown className="size-3" />
                          {p.guildName}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <div className="text-sm">{p.account?.username || p.username || "—"}</div>
                      {p.account?.nickname ? (
                        <div className="text-muted-foreground text-[11px]">{p.account.nickname}</div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="font-mono text-[11px]">
                          Lv.{p.level}
                        </Badge>
                        <span className="text-muted-foreground text-xs">{displayRealm(p)}</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {formatCompactNumber(p.combatPower)}
                    </TableCell>
                    <TableCell>
                      {p.vipLevel > 0 ? (
                        <Badge variant="gold">VIP {p.vipLevel}</Badge>
                      ) : (
                        <span className="text-muted-foreground text-xs">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {p.banned ? (
                        <Badge variant="destructive">已封禁</Badge>
                      ) : p.online ? (
                        <Badge variant="success">
                          <span className="size-1.5 rounded-full bg-emerald-500" />
                          在线
                        </Badge>
                      ) : (
                        <Badge variant="secondary">离线</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDetail(p.roleId);
                        }}
                      >
                        <Eye className="size-3.5" />
                        详情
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

      {selectedRoleId !== null ? (
        <PlayerDetailSheet
          roleId={selectedRoleId}
          open={detailOpen}
          onOpenChange={(open) => {
            setDetailOpen(open);
            if (!open) setSelectedRoleId(null);
          }}
          onChanged={() => setReloadKey((k) => k + 1)}
        />
      ) : null}
    </Card>
  );
}

/* ========================================================================== */
/*                                 角色详情 Sheet                              */
/* ========================================================================== */

function PlayerDetailSheet({
  roleId,
  open,
  onOpenChange,
  onChanged,
}: {
  roleId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = React.useState<PlayerDetailData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");

  const [editForm, setEditForm] = React.useState<EditForm>({ name: "", level: "", vipLevel: "" });
  const [savingEdit, setSavingEdit] = React.useState(false);

  const [grantRows, setGrantRows] = React.useState<GrantRow[]>([]);
  const [granting, setGranting] = React.useState(false);
  const rowSeq = React.useRef(0);
  const [pickerOpen, setPickerOpen] = React.useState(false);

  const [inventoryFilter, setInventoryFilter] = React.useState("");

  const [kickOpen, setKickOpen] = React.useState(false);
  const [kickLoading, setKickLoading] = React.useState(false);
  const [kickError, setKickError] = React.useState("");

  const nextRowKey = () => {
    rowSeq.current += 1;
    return rowSeq.current;
  };

  const loadDetail = React.useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError("");
      try {
        const data = await apiRequest<PlayerDetailData>(`/players/${roleId}`);
        setDetail(data);
        const p = data.profile;
        setEditForm({
          name: p?.name ?? "",
          level: String(p?.level ?? 1),
          vipLevel: String(p?.vipLevel ?? 0),
        });
      } catch (e) {
        setError(getErrorMessage(e, "加载角色详情失败"));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [roleId]
  );

  React.useEffect(() => {
    setDetail(null);
    setGrantRows([]);
    setInventoryFilter("");
    setKickError("");
    void loadDetail();
  }, [loadDetail]);

  const profile = detail?.profile;
  const currencies: Record<string, number> = detail?.currencies ?? {};
  const items = React.useMemo(
    () => (Array.isArray(detail?.items) ? detail!.items!.slice() : []).sort((a, b) => Number(b.count) - Number(a.count)),
    [detail]
  );
  const filteredItems = React.useMemo(() => {
    const kw = inventoryFilter.trim().toLowerCase();
    if (!kw) return items;
    return items.filter((it) => {
      const name = (it._displayName || it.name || "").toLowerCase();
      return String(it.id).includes(kw) || name.includes(kw);
    });
  }, [items, inventoryFilter]);

  /* ---------------------------- 基础信息保存 ---------------------------- */
  const handleSaveEdit = async () => {
    if (!profile) return;
    const name = editForm.name.trim();
    const level = parsePositiveInt(editForm.level);
    const vipRaw = editForm.vipLevel.trim() === "" ? 0 : Number(editForm.vipLevel);
    if (!name) {
      toast.error("角色昵称不能为空");
      return;
    }
    if (name.length > 16) {
      toast.error("角色昵称最长 16 个字符");
      return;
    }
    if (level === null || level < 1 || level > 9999) {
      toast.error("等级需为 1 - 9999 的正整数");
      return;
    }
    if (!Number.isInteger(vipRaw) || vipRaw < 0 || vipRaw > 99) {
      toast.error("VIP 等级需为 0 - 99 的整数");
      return;
    }
    const payload: Record<string, unknown> = {};
    if (name !== profile.name) payload.name = name;
    if (level !== profile.level) payload.level = level;
    if (vipRaw !== (profile.vipLevel ?? 0)) payload.vipLevel = vipRaw;
    if (Object.keys(payload).length === 0) {
      toast.info("基础信息未发生变化");
      return;
    }
    setSavingEdit(true);
    try {
      await apiRequest(`/players/${roleId}`, { method: "PATCH", body: payload });
      toast.success(`已更新角色「${name}」的基础信息`);
      await loadDetail(true);
      onChanged();
    } catch (e) {
      toast.error(getErrorMessage(e, "保存基础信息失败"));
    } finally {
      setSavingEdit(false);
    }
  };

  /* ------------------------------ 资源发放 ------------------------------ */
  const addGrantRow = (row: Omit<GrantRow, "key">) => {
    setGrantRows((prev) => [...prev, { ...row, key: nextRowKey() }]);
  };

  const addQuickPreset = (preset: (typeof QUICK_GRANT_PRESETS)[number]) => {
    setGrantRows((prev) => [
      ...prev,
      ...preset.items.map((it) => ({
        key: nextRowKey(),
        kind: it.kind,
        id: it.id,
        count: String(it.count),
        name: it.name ?? (it.kind === "currency" ? currencyName(it.id) : undefined),
      })),
    ]);
  };

  const updateGrantRow = (key: number, patch: Partial<GrantRow>) => {
    setGrantRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const removeGrantRow = (key: number) => {
    setGrantRows((prev) => prev.filter((r) => r.key !== key));
  };

  const handleGrant = async () => {
    if (grantRows.length === 0) {
      toast.error("请先添加要发放的货币或物品");
      return;
    }
    const currencyMap: Record<string, number> = {};
    const itemList: Array<{ id: string; count: number }> = [];
    for (const row of grantRows) {
      const id = row.id.trim();
      const count = parsePositiveInt(row.count);
      const label = row.kind === "currency" ? currencyName(id) : row.name || `物品 #${id}`;
      if (!id || !/^\d+$/.test(id)) {
        toast.error(`${row.kind === "currency" ? "货币" : "物品"} ID 必须为数字`);
        return;
      }
      if (count === null) {
        toast.error(`「${label}」数量需为正整数`);
        return;
      }
      if (row.kind === "currency") {
        currencyMap[id] = (currencyMap[id] ?? 0) + count;
      } else {
        itemList.push({ id, count });
      }
    }
    const body: Record<string, unknown> = {};
    if (Object.keys(currencyMap).length > 0) body.currencies = currencyMap;
    if (itemList.length > 0) body.items = itemList;

    setGranting(true);
    try {
      const res = await apiRequest<GrantResult>(`/players/${roleId}/grant`, {
        method: "POST",
        body,
      });
      const count = res.granted?.length ?? Object.keys(currencyMap).length + itemList.length;
      toast.success(`已向「${profile?.name ?? `角色 #${roleId}`}」发放 ${count} 项资源`, {
        description: "资源已直接写入存档背包。",
      });
      setGrantRows([]);
      await loadDetail(true);
      onChanged();
    } catch (e) {
      toast.error(getErrorMessage(e, "资源发放失败"));
    } finally {
      setGranting(false);
    }
  };

  /* ------------------------------ 踢下线 ------------------------------ */
  const handleKick = async () => {
    setKickLoading(true);
    setKickError("");
    try {
      await apiRequest(`/players/${roleId}/kick`, {
        method: "POST",
        body: { reason: "管理后台手动踢下线" },
      });
      toast.success(`已将「${profile?.name ?? `角色 #${roleId}`}」踢下线`);
      setKickOpen(false);
      await loadDetail(true);
      onChanged();
    } catch (e) {
      const msg = getErrorMessage(e, "踢下线失败");
      setKickError(msg);
      toast.error(msg);
    } finally {
      setKickLoading(false);
    }
  };

  const accountInfo = detail?.account ?? null;

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl lg:max-w-3xl"
        >
          <SheetHeader className="border-b px-5 py-4 pr-12">
            <SheetTitle className="flex flex-wrap items-center gap-2 text-base">
              <span className="truncate">
                {profile?.name ?? (loading ? "加载角色详情…" : `角色 #${roleId}`)}
              </span>
              <Badge variant="outline" className="font-mono text-[11px]">
                ID {roleId}
              </Badge>
              {detail?.online ? (
                <Badge variant="success">在线</Badge>
              ) : detail ? (
                <Badge variant="secondary">离线</Badge>
              ) : null}
              {detail?.account?.banned ? <Badge variant="destructive">账号已封禁</Badge> : null}
            </SheetTitle>
            <SheetDescription>
              {profile
                ? `${displayRealm(profile)} · Lv.${profile.level} · 战力 ${formatCompactNumber(profile.combatPower ?? 0)}${profile.guildName ? ` · 仙盟「${profile.guildName}」` : ""}`
                : "查看角色完整存档、背包物品与属性概览。"}
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {error ? (
              <ErrorBanner message={error} onRetry={() => void loadDetail()} />
            ) : loading && !detail ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <Skeleton key={i} className="h-20 rounded-lg" />
                  ))}
                </div>
                <Skeleton className="h-44 rounded-lg" />
                <Skeleton className="h-56 rounded-lg" />
                <Skeleton className="h-40 rounded-lg" />
              </div>
            ) : detail ? (
              <>
                {/* 概览统计 */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <MiniStat label="角色等级" value={`Lv.${profile?.level ?? "—"}`} icon={Sparkles} />
                  <MiniStat label="当前境界" value={displayRealm(profile ?? {})} icon={Crown} />
                  <MiniStat
                    label="综合战力"
                    value={formatCompactNumber(profile?.combatPower ?? 0)}
                    icon={Swords}
                  />
                  <MiniStat
                    label="VIP 等级"
                    value={profile?.vipLevel ? `VIP ${profile.vipLevel}` : "未开通"}
                    icon={Crown}
                  />
                </div>

                {/* 账号信息 + 踢下线 */}
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center justify-between gap-2 text-sm">
                      <span className="flex items-center gap-2">
                        <UserCog className="size-4" />
                        关联账号与操作
                      </span>
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={!detail.online}
                        onClick={() => {
                          setKickError("");
                          setKickOpen(true);
                        }}
                      >
                        <LogOut className="size-3.5" />
                        踢下线
                      </Button>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                    <InfoRow label="所属账号" value={accountInfo?.username || "—"} mono />
                    <InfoRow label="账号用户 ID" value={String(accountInfo?.userId ?? detail.userId ?? "—")} mono />
                    <InfoRow label="服务器" value={`S${detail.serverId ?? profile?.serverId ?? 1}`} />
                    <InfoRow label="存档键" value={detail.saveKey || "—"} mono />
                    <InfoRow label="最后登录" value={formatTimestamp(profile?.lastLogin ?? accountInfo?.lastLoginAt)} />
                    <InfoRow label="最后离线" value={formatTimestamp(profile?.lastOffline)} />
                    <InfoRow label="角色创建" value={formatTimestamp(profile?.createTime)} />
                    <InfoRow
                      label="仙盟"
                      value={detail.guild?.name ? `${detail.guild.name}（Lv.${detail.guild.level ?? 1}）` : "未加入仙盟"}
                    />
                    {accountInfo?.banned ? (
                      <div className="sm:col-span-2">
                        <Alert variant="destructive" className="py-2.5">
                          <ShieldAlert className="size-4" />
                          <AlertTitle className="text-xs">账号处于封禁状态</AlertTitle>
                          <AlertDescription className="text-xs">
                            {accountInfo.banReason || "未填写封禁理由"}
                          </AlertDescription>
                        </Alert>
                      </div>
                    ) : null}
                  </CardContent>
                </Card>

                {/* 基础信息编辑 */}
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Pencil className="size-4" />
                      基础信息编辑
                    </CardTitle>
                    <CardDescription>修改角色昵称、等级与 VIP 等级，保存后立即持久化至存档。</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="space-y-1.5 sm:col-span-1">
                        <Label htmlFor="edit-name">角色昵称</Label>
                        <Input
                          id="edit-name"
                          maxLength={16}
                          value={editForm.name}
                          onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="edit-level">等级（1-9999）</Label>
                        <Input
                          id="edit-level"
                          inputMode="numeric"
                          value={editForm.level}
                          onChange={(e) =>
                            setEditForm((f) => ({ ...f, level: e.target.value.replace(/[^\d]/g, "") }))
                          }
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="edit-vip">VIP 等级（0-99）</Label>
                        <Input
                          id="edit-vip"
                          inputMode="numeric"
                          value={editForm.vipLevel}
                          onChange={(e) =>
                            setEditForm((f) => ({
                              ...f,
                              vipLevel: e.target.value.replace(/[^\d]/g, ""),
                            }))
                          }
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <Button onClick={() => void handleSaveEdit()} disabled={savingEdit}>
                        {savingEdit ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <Save className="size-4" />
                        )}
                        保存基础信息
                      </Button>
                    </div>
                  </CardContent>
                </Card>

                {/* 资源发放 */}
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Gift className="size-4" />
                      资源发放
                    </CardTitle>
                    <CardDescription>
                      支持发放货币与物品；可点击快捷组合，或手动添加条目并从配置表搜索物品。
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="space-y-1.5">
                      <Label className="text-muted-foreground text-xs">快捷组合</Label>
                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_GRANT_PRESETS.map((preset) => (
                          <Button
                            key={preset.key}
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs"
                            onClick={() => addQuickPreset(preset)}
                          >
                            <Plus className="size-3" />
                            {preset.label}
                          </Button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-muted-foreground text-xs">常用物品</Label>
                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_ITEM_PRESETS.map((it) => (
                          <Button
                            key={it.id}
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="h-7 text-xs"
                            title={it.hint}
                            onClick={() =>
                              addGrantRow({
                                kind: "item",
                                id: it.id,
                                count: String(it.defaultCount),
                                name: it.name,
                              })
                            }
                          >
                            <Package className="size-3" />
                            {it.name} ×{it.defaultCount}
                          </Button>
                        ))}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => setPickerOpen(true)}
                        >
                          <Search className="size-3" />
                          配置表搜索物品…
                        </Button>
                      </div>
                    </div>

                    {grantRows.length > 0 ? (
                      <div className="space-y-2 rounded-lg border p-2.5">
                        {grantRows.map((row) => (
                          <div key={row.key} className="flex flex-wrap items-center gap-2">
                            <Badge variant={row.kind === "currency" ? "gold" : "info"} className="w-11 justify-center">
                              {row.kind === "currency" ? "货币" : "物品"}
                            </Badge>
                            <Input
                              className="h-8 w-24 font-mono text-xs"
                              placeholder="ID"
                              inputMode="numeric"
                              value={row.id}
                              onChange={(e) =>
                                updateGrantRow(row.key, {
                                  id: e.target.value.replace(/[^\d]/g, ""),
                                  name: undefined,
                                })
                              }
                            />
                            <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
                              {row.kind === "currency"
                                ? currencyName(row.id)
                                : row.name || `物品 #${row.id || "?"}`}
                            </span>
                            <div className="flex items-center gap-1">
                              <span className="text-muted-foreground text-xs">×</span>
                              <Input
                                className="h-8 w-28 font-mono text-xs"
                                placeholder="数量"
                                inputMode="numeric"
                                value={row.count}
                                onChange={(e) =>
                                  updateGrantRow(row.key, {
                                    count: e.target.value.replace(/[^\d]/g, ""),
                                  })
                                }
                              />
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label="移除条目"
                              onClick={() => removeGrantRow(row.key)}
                            >
                              <Trash2 className="text-destructive size-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-muted-foreground rounded-lg border border-dashed px-3 py-4 text-center text-xs">
                        尚未添加发放条目，点击上方快捷组合或下方按钮添加。
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            addGrantRow({ kind: "currency", id: "2", count: "100" })
                          }
                        >
                          <Coins className="size-3.5" />
                          添加货币
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => addGrantRow({ kind: "item", id: "", count: "1" })}
                        >
                          <Package className="size-3.5" />
                          添加物品
                        </Button>
                        {grantRows.length > 0 ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setGrantRows([])}
                          >
                            <Trash2 className="size-3.5" />
                            清空
                          </Button>
                        ) : null}
                      </div>
                      <Button
                        variant="gold"
                        onClick={() => void handleGrant()}
                        disabled={granting || grantRows.length === 0}
                      >
                        {granting ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <Gift className="size-4" />
                        )}
                        确认发放
                      </Button>
                    </div>
                  </CardContent>
                </Card>

                {/* 货币与背包概览 */}
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Package className="size-4" />
                      属性与背包概览
                    </CardTitle>
                    <CardDescription>
                      共 {items.length} 种背包物品 · {detail.buildings?.length ?? 0} 座建筑 ·{" "}
                      {detail.fairies?.length ?? 0} 名仙灵 · {detail.pets?.length ?? 0} 只仙宠 ·{" "}
                      {detail.apprentices?.length ?? 0} 名弟子 · {detail.mailCount ?? 0} 封邮件
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {CURRENCY_LIST.map((c) => (
                        <div
                          key={c.id}
                          className="bg-muted/40 flex flex-col gap-0.5 rounded-lg border px-3 py-2"
                          title={c.desc}
                        >
                          <span className="text-muted-foreground text-[11px]">
                            {c.name}
                            <span className="ml-1 font-mono opacity-60">#{c.id}</span>
                          </span>
                          <span className={cn("font-mono text-sm font-semibold", c.tone)}>
                            {formatCompactNumber(currencies[c.id] ?? 0)}
                          </span>
                        </div>
                      ))}
                    </div>

                    <Separator />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium">背包物品</p>
                      <div className="relative w-full sm:w-56">
                        <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
                        <Input
                          className="h-8 pl-8 text-xs"
                          placeholder="筛选物品 ID / 名称…"
                          value={inventoryFilter}
                          onChange={(e) => setInventoryFilter(e.target.value)}
                        />
                      </div>
                    </div>

                    {filteredItems.length === 0 ? (
                      <p className="text-muted-foreground rounded-lg border border-dashed py-6 text-center text-xs">
                        {items.length === 0 ? "背包为空" : "没有匹配的物品"}
                      </p>
                    ) : (
                      <ScrollArea className="h-[220px] rounded-lg border">
                        <Table>
                          <TableHeader>
                            <TableRow className="hover:bg-transparent">
                              <TableHead className="h-8 text-xs">物品 ID</TableHead>
                              <TableHead className="h-8 text-xs">名称</TableHead>
                              <TableHead className="h-8 text-right text-xs">数量</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {filteredItems.slice(0, 120).map((it) => (
                              <TableRow key={String(it.id)}>
                                <TableCell className="py-1.5 font-mono text-xs">{String(it.id)}</TableCell>
                                <TableCell className="max-w-[220px] truncate py-1.5 text-xs">
                                  {it._displayName ||
                                    it.name ||
                                    CURRENCY_LIST.find((c) => c.id === String(it.id))?.name ||
                                    "—"}
                                </TableCell>
                                <TableCell className="py-1.5 text-right font-mono text-xs">
                                  {Number(it.count).toLocaleString("zh-CN")}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </ScrollArea>
                    )}

                    {(detail.buildings?.length ?? 0) > 0 ? (
                      <div className="space-y-1.5">
                        <p className="text-sm font-medium">建筑</p>
                        <div className="flex flex-wrap gap-1.5">
                          {detail.buildings!.map((b) => (
                            <Badge key={String(b.id)} variant="outline" className="font-normal">
                              <Building2 className="size-3" />
                              {b._displayName || b.name || `建筑 #${b.id}`} · Lv.{b.level}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </CardContent>
                </Card>

                {/* 原始存档 */}
                <CollapsibleSection
                  title="原始存档 JSON"
                  description="完整角色存档对象，仅供排查问题参考；可直接复制用于离线分析。"
                >
                  {detail.rawSave ? (
                    <JsonViewer
                      value={detail.rawSave}
                      filename={`save-${detail.roleId}.json`}
                      maxHeight={420}
                    />
                  ) : (
                    <p className="text-muted-foreground text-xs">后端未返回原始存档数据。</p>
                  )}
                </CollapsibleSection>
              </>
            ) : (
              <EmptyState title="角色不存在" description="该角色可能已被删除或存档不可读取。" />
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* 踢下线二次确认 */}
      <ConfirmDialog
        open={kickOpen}
        onOpenChange={setKickOpen}
        title="确认将该角色踢下线？"
        description={
          <div className="space-y-2">
            <p>
              角色「{profile?.name ?? `#${roleId}`}」（ID {roleId}）将立即断开游戏连接，未保存的临时状态可能丢失。
            </p>
            {kickError ? <p className="text-destructive text-xs">{kickError}</p> : null}
          </div>
        }
        confirmLabel="踢下线"
        destructive
        loading={kickLoading}
        onConfirm={handleKick}
      />

      {/* 配置表选择物品 */}
      <ItemPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onSelect={(item) => {
          addGrantRow({ kind: "item", id: item.id, count: "1", name: item.name });
          toast.success(`已添加物品 #${item.id} ${item.name ?? ""}`);
        }}
      />
    </>
  );
}

function MiniStat({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="bg-muted/35 flex items-center gap-2.5 rounded-lg border px-3 py-2.5">
      <div className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-md">
        <Icon className="size-4" />
      </div>
      <div className="min-w-0">
        <p className="text-muted-foreground text-[11px]">{label}</p>
        <p className="truncate text-sm font-semibold">{value}</p>
      </div>
    </div>
  );
}

function InfoRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-dashed py-1.5 last:border-b-0 sm:border-b-0">
      <span className="text-muted-foreground shrink-0 text-xs">{label}</span>
      <span className={cn("truncate text-right text-xs", mono && "font-mono")} title={value}>
        {value}
      </span>
    </div>
  );
}

/* ========================================================================== */
/*                                 账号管理                                   */
/* ========================================================================== */

function AccountsPanel() {
  const [query, setQuery] = React.useState("");
  const debouncedQuery = useDebouncedValue(query.trim(), 350);
  const [bannedFilter, setBannedFilter] = React.useState<BannedFilter>("all");
  const [page, setPage] = React.useState(1);
  const [reloadKey, setReloadKey] = React.useState(0);

  const [data, setData] = React.useState<Paged<AccountRow> | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");

  const [banDialog, setBanDialog] = React.useState<BanDialogState>({
    open: false,
    account: null,
    banned: true,
    reason: "",
  });
  const [banLoading, setBanLoading] = React.useState(false);
  const [banError, setBanError] = React.useState("");

  const [resetDialog, setResetDialog] = React.useState<ResetDialogState>({
    open: false,
    account: null,
    password: "",
    loading: false,
    result: null,
  });
  const [resetError, setResetError] = React.useState("");
  const [copiedPwd, setCopiedPwd] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiRequest<Paged<AccountRow>>("/accounts", {
        params: {
          page,
          pageSize: ACCOUNT_PAGE_SIZE,
          q: debouncedQuery || undefined,
          banned:
            bannedFilter === "all" ? undefined : bannedFilter === "banned" ? "true" : "false",
        },
      });
      setData({
        items: Array.isArray(res.items) ? res.items : [],
        total: Number(res.total) || 0,
        page: Number(res.page) || page,
        pageSize: Number(res.pageSize) || ACCOUNT_PAGE_SIZE,
        totalPages: Number(res.totalPages) || 1,
      });
    } catch (e) {
      setError(getErrorMessage(e, "加载账号列表失败"));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [page, debouncedQuery, bannedFilter]);

  React.useEffect(() => {
    void load();
  }, [load, reloadKey]);

  React.useEffect(() => {
    setPage(1);
  }, [debouncedQuery, bannedFilter]);

  const openBanDialog = (account: AccountRow) => {
    setBanError("");
    setBanDialog({
      open: true,
      account,
      banned: !account.banned,
      reason: "",
    });
  };

  const handleBanSubmit = async () => {
    const account = banDialog.account;
    if (!account) return;
    const reason = banDialog.reason.trim();
    if (banDialog.banned && !reason) {
      setBanError("封禁账号时请填写封禁理由，便于后续追溯。");
      return;
    }
    setBanLoading(true);
    setBanError("");
    try {
      await apiRequest(`/accounts/${encodeURIComponent(account.username)}/ban`, {
        method: "POST",
        body: { banned: banDialog.banned, reason: reason || undefined },
      });
      toast.success(
        banDialog.banned
          ? `账号「${account.username}」已封禁`
          : `账号「${account.username}」已解除封禁`
      );
      setBanDialog((prev) => ({ ...prev, open: false }));
      setReloadKey((k) => k + 1);
    } catch (e) {
      const msg = getErrorMessage(e, "操作失败");
      setBanError(msg);
      toast.error(msg);
    } finally {
      setBanLoading(false);
    }
  };

  const openResetDialog = (account: AccountRow) => {
    setResetError("");
    setCopiedPwd(false);
    setResetDialog({
      open: true,
      account,
      password: "",
      loading: false,
      result: null,
    });
  };

  const handleResetSubmit = async () => {
    const account = resetDialog.account;
    if (!account) return;
    const pwd = resetDialog.password.trim();
    if (pwd && (pwd.length < 6 || pwd.length > 64)) {
      setResetError("自定义密码长度需为 6 - 64 位；留空则由系统生成随机密码。");
      return;
    }
    setResetDialog((prev) => ({ ...prev, loading: true }));
    setResetError("");
    try {
      const res = await apiRequest<{
        username: string;
        userId?: number;
        password: string;
        generated?: boolean;
      }>(`/accounts/${encodeURIComponent(account.username)}/reset-password`, {
        method: "POST",
        body: pwd ? { password: pwd } : {},
      });
      setResetDialog((prev) => ({
        ...prev,
        loading: false,
        result: {
          username: res.username || account.username,
          userId: res.userId,
          password: res.password || pwd,
          generated: res.generated,
        },
      }));
      toast.success(`账号「${account.username}」密码已重置`);
    } catch (e) {
      const msg = getErrorMessage(e, "重置密码失败");
      setResetError(msg);
      setResetDialog((prev) => ({ ...prev, loading: false }));
      toast.error(msg);
    }
  };

  const rows = data?.items ?? [];
  const hasFilter = Boolean(debouncedQuery) || bannedFilter !== "all";

  return (
    <Card className="overflow-hidden">
      <CardHeader className="gap-3 border-b">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <UserCog className="size-4" />
              账号列表
            </CardTitle>
            <CardDescription>管理注册账号：查看关联角色、封禁 / 解封账号、重置登录密码。</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
              <Input
                className="pl-8"
                placeholder="搜索用户名 / 昵称 / 账号 ID…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <Select
              value={bannedFilter}
              onValueChange={(v) => setBannedFilter(v as BannedFilter)}
            >
              <SelectTrigger className="w-[130px]">
                <SelectValue placeholder="账号状态" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部账号</SelectItem>
                <SelectItem value="active">正常账号</SelectItem>
                <SelectItem value="banned">已封禁</SelectItem>
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="icon"
              onClick={() => setReloadKey((k) => k + 1)}
              disabled={loading}
              aria-label="刷新账号列表"
              title="刷新"
            >
              <RefreshCw className={cn("size-4", loading && "animate-spin")} />
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {error ? (
          <div className="p-4">
            <ErrorBanner message={error} onRetry={() => setReloadKey((k) => k + 1)} />
          </div>
        ) : loading && !data ? (
          <TableSkeleton rows={10} cols={6} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Users}
            title="没有找到符合条件的账号"
            description={hasFilter ? "可尝试更换关键词或调整账号状态筛选。" : "当前暂无注册账号。"}
          >
            {hasFilter ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setBannedFilter("all");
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
                  <TableHead className="w-[150px]">账号</TableHead>
                  <TableHead className="min-w-[100px]">昵称</TableHead>
                  <TableHead className="min-w-[200px]">关联角色</TableHead>
                  <TableHead className="w-[110px]">状态</TableHead>
                  <TableHead className="min-w-[140px]">注册 / 最后登录</TableHead>
                  <TableHead className="w-[190px] text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((acc) => (
                  <TableRow key={`${acc.userId}-${acc.username}`}>
                    <TableCell>
                      <div className="font-medium">{acc.username}</div>
                      <div className="text-muted-foreground font-mono text-[11px]">UID {acc.userId}</div>
                    </TableCell>
                    <TableCell className="text-sm">{acc.nickname || "—"}</TableCell>
                    <TableCell>
                      {acc.roles && acc.roles.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {acc.roles.slice(0, 3).map((r) => (
                            <Badge
                              key={r.roleId}
                              variant={r.online ? "success" : "outline"}
                              className="max-w-[160px] font-normal"
                              title={`角色 ID ${r.roleId} · Lv.${r.level} · 战力 ${formatCompactNumber(r.combatPower)}`}
                            >
                              <span className="truncate">{r.name}</span>
                              <span className="font-mono opacity-60">#{r.roleId}</span>
                            </Badge>
                          ))}
                          {acc.roles.length > 3 ? (
                            <Badge variant="secondary">+{acc.roles.length - 3}</Badge>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-xs">暂无角色存档</span>
                      )}
                      <div className="text-muted-foreground mt-1 text-[11px]">
                        共 {acc.roleCount ?? acc.roles?.length ?? 0} 个角色
                      </div>
                    </TableCell>
                    <TableCell>
                      {acc.banned ? (
                        <div className="space-y-0.5">
                          <Badge variant="destructive">已封禁</Badge>
                          {acc.banReason ? (
                            <p
                              className="text-muted-foreground max-w-[130px] truncate text-[11px]"
                              title={acc.banReason}
                            >
                              {acc.banReason}
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <Badge variant="success">正常</Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="text-xs">{formatTimestamp(acc.createdAt)}</div>
                      <div className="text-muted-foreground text-[11px]">
                        登录：{acc.lastLoginAt ? formatRelativeTime(acc.lastLoginAt) : "从未登录"}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant={acc.banned ? "outline" : "destructive"}
                          size="sm"
                          onClick={() => openBanDialog(acc)}
                        >
                          {acc.banned ? (
                            <>
                              <ShieldCheck className="size-3.5" />
                              解封
                            </>
                          ) : (
                            <>
                              <Ban className="size-3.5" />
                              封禁
                            </>
                          )}
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => openResetDialog(acc)}>
                          <KeyRound className="size-3.5" />
                          重置密码
                        </Button>
                      </div>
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

      {/* 封禁 / 解封对话框 */}
      <Dialog
        open={banDialog.open}
        onOpenChange={(open) => {
          if (!banLoading) setBanDialog((prev) => ({ ...prev, open }));
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {banDialog.banned ? (
                <Ban className="text-destructive size-4" />
              ) : (
                <ShieldCheck className="size-4" />
              )}
              {banDialog.banned ? "封禁账号" : "解除封禁"}
            </DialogTitle>
            <DialogDescription>
              {banDialog.banned
                ? `封禁后账号「${banDialog.account?.username ?? ""}」将无法登录游戏，请谨慎操作。`
                : `将恢复账号「${banDialog.account?.username ?? ""}」的正常登录权限。`}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            {banDialog.account ? (
              <div className="bg-muted/40 flex items-center justify-between rounded-md border px-3 py-2 text-xs">
                <span>
                  账号：<strong>{banDialog.account.username}</strong>
                </span>
                <span className="text-muted-foreground">UID {banDialog.account.userId}</span>
              </div>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="ban-reason">
                {banDialog.banned ? "封禁理由（必填）" : "解封备注（可选）"}
              </Label>
              <Textarea
                id="ban-reason"
                rows={3}
                maxLength={200}
                placeholder={
                  banDialog.banned
                    ? "例如：使用外挂 / 恶意刷资源 / 言语违规…"
                    : "例如：申诉复核通过，解除封禁"
                }
                value={banDialog.reason}
                onChange={(e) =>
                  setBanDialog((prev) => ({ ...prev, reason: e.target.value }))
                }
              />
              <p className="text-muted-foreground text-right text-[11px]">
                {banDialog.reason.length} / 200
              </p>
            </div>
            {banError ? (
              <p className="text-destructive text-xs" role="alert">
                {banError}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              disabled={banLoading}
              onClick={() => setBanDialog((prev) => ({ ...prev, open: false }))}
            >
              取消
            </Button>
            <Button
              variant={banDialog.banned ? "destructive" : "default"}
              disabled={banLoading}
              onClick={() => void handleBanSubmit()}
            >
              {banLoading ? <Loader2 className="size-4 animate-spin" /> : null}
              {banDialog.banned ? "确认封禁" : "确认解封"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 重置密码对话框 */}
      <Dialog
        open={resetDialog.open}
        onOpenChange={(open) => {
          if (!resetDialog.loading) setResetDialog((prev) => ({ ...prev, open }));
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="size-4" />
              重置账号密码
            </DialogTitle>
            <DialogDescription>
              重置账号「{resetDialog.account?.username ?? ""}」的登录密码。可自定义新密码，或留空由系统自动生成。
            </DialogDescription>
          </DialogHeader>

          {resetDialog.result ? (
            <div className="space-y-3">
              <Alert>
                <Check className="size-4" />
                <AlertTitle>密码已重置成功</AlertTitle>
                <AlertDescription>
                  请立即复制并安全地告知玩家；关闭窗口后不会再次展示明文密码。
                </AlertDescription>
              </Alert>
              <div className="bg-muted/50 flex items-center justify-between gap-2 rounded-md border px-3 py-2.5">
                <code className="min-w-0 flex-1 truncate font-mono text-sm">
                  {resetDialog.result.password}
                </code>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    const ok = await copyText(resetDialog.result?.password || "");
                    if (ok) {
                      setCopiedPwd(true);
                      toast.success("新密码已复制到剪贴板");
                      window.setTimeout(() => setCopiedPwd(false), 1600);
                    } else {
                      toast.error("复制失败，请手动选择复制");
                    }
                  }}
                >
                  {copiedPwd ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  {copiedPwd ? "已复制" : "复制密码"}
                </Button>
              </div>
              <p className="text-muted-foreground text-xs">
                账号：{resetDialog.result.username}
                {resetDialog.result.generated ? "（系统随机生成）" : "（自定义密码）"}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="new-password">新密码（可选，6-64 位）</Label>
                <Input
                  id="new-password"
                  autoComplete="new-password"
                  placeholder="留空将自动生成随机密码"
                  value={resetDialog.password}
                  onChange={(e) =>
                    setResetDialog((prev) => ({ ...prev, password: e.target.value }))
                  }
                />
              </div>
              {resetError ? (
                <p className="text-destructive text-xs" role="alert">
                  {resetError}
                </p>
              ) : null}
            </div>
          )}

          <DialogFooter>
            {resetDialog.result ? (
              <Button
                onClick={() => setResetDialog((prev) => ({ ...prev, open: false }))}
              >
                完成
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  disabled={resetDialog.loading}
                  onClick={() => setResetDialog((prev) => ({ ...prev, open: false }))}
                >
                  取消
                </Button>
                <Button
                  disabled={resetDialog.loading}
                  onClick={() => void handleResetSubmit()}
                >
                  {resetDialog.loading ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <KeyRound className="size-4" />
                  )}
                  重置密码
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
