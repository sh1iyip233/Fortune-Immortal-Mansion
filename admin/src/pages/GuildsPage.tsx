import * as React from "react";
import {
  AlertTriangle,
  Castle,
  Coins,
  Crown,
  Eye,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Trash2,
  UserRound,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { apiRequest, getErrorMessage } from "@/lib/api";
import { cn, formatCompactNumber, formatTimestamp } from "@/lib/utils";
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
import { Separator } from "@/components/ui/separator";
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
import {
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  PageHeader,
  PaginationBar,
  TableSkeleton,
  useDebouncedValue,
} from "@/components/features/shared";
import type {
  GuildDetailData,
  GuildMemberRow,
  GuildRow,
  Paged,
} from "@/components/features/types";

const PAGE_SIZE = 15;

interface GuildEditForm {
  notice: string;
  innerNotice: string;
  level: string;
  exp: string;
  funds: string;
}

export default function GuildsPage() {
  const [query, setQuery] = React.useState("");
  const debouncedQuery = useDebouncedValue(query.trim(), 350);
  const [page, setPage] = React.useState(1);
  const [reloadKey, setReloadKey] = React.useState(0);

  const [data, setData] = React.useState<Paged<GuildRow> | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");

  const [selectedGuildId, setSelectedGuildId] = React.useState<number | null>(null);
  const [detailOpen, setDetailOpen] = React.useState(false);
  const [detailTab, setDetailTab] = React.useState<"members" | "edit">("members");

  const [detail, setDetail] = React.useState<GuildDetailData | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [detailError, setDetailError] = React.useState("");

  const [editForm, setEditForm] = React.useState<GuildEditForm>({
    notice: "",
    innerNotice: "",
    level: "1",
    exp: "0",
    funds: "0",
  });
  const [saving, setSaving] = React.useState(false);

  const [disbandTarget, setDisbandTarget] = React.useState<{
    id: number;
    name: string;
    memberCount: number;
  } | null>(null);
  const [disbandLoading, setDisbandLoading] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiRequest<Paged<GuildRow>>("/guilds", {
        params: {
          page,
          pageSize: PAGE_SIZE,
          q: debouncedQuery || undefined,
        },
      });
      setData({
        items: Array.isArray(res.items) ? res.items : [],
        total: Number(res.total) || 0,
        page: Number(res.page) || page,
        pageSize: Number(res.pageSize) || PAGE_SIZE,
        totalPages: Number(res.totalPages) || 1,
      });
    } catch (e) {
      setError(getErrorMessage(e, "加载仙盟列表失败"));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [page, debouncedQuery]);

  React.useEffect(() => {
    void load();
  }, [load, reloadKey]);

  React.useEffect(() => {
    setPage(1);
  }, [debouncedQuery]);

  const loadDetail = React.useCallback(
    async (guildId: number, showLoading = true) => {
      if (showLoading) {
        setDetailLoading(true);
        setDetail(null);
      }
      setDetailError("");
      try {
        const res = await apiRequest<GuildDetailData>(`/guilds/${guildId}`);
        const g = res.guild;
        const members = Array.isArray(res.members) ? res.members : [];
        setDetail({ guild: g, members });
        setEditForm({
          notice: g?.notice ?? "",
          innerNotice: g?.innerNotice ?? "",
          level: String(g?.level ?? 1),
          exp: String(g?.exp ?? 0),
          funds: String(g?.funds ?? 0),
        });
      } catch (e) {
        setDetailError(getErrorMessage(e, "加载仙盟详情失败"));
      } finally {
        if (showLoading) setDetailLoading(false);
      }
    },
    []
  );

  const openGuild = (guild: GuildRow, tab: "members" | "edit" = "members") => {
    setSelectedGuildId(guild.id);
    setDetailTab(tab);
    setDetailOpen(true);
    void loadDetail(guild.id);
  };

  const closeGuild = () => {
    setDetailOpen(false);
    setSelectedGuildId(null);
    setDetail(null);
    setDetailError("");
  };

  const handleSave = async () => {
    if (!detail || selectedGuildId === null) return;
    const g = detail.guild;
    const level = Number(editForm.level);
    const exp = Number(editForm.exp);
    const funds = Number(editForm.funds);
    if (!Number.isInteger(level) || level < 1 || level > 100) {
      toast.error("仙盟等级需为 1 - 100 的整数");
      return;
    }
    if (!Number.isFinite(exp) || exp < 0 || !Number.isInteger(exp)) {
      toast.error("仙盟经验需为非负整数");
      return;
    }
    if (!Number.isFinite(funds) || funds < 0 || !Number.isInteger(funds)) {
      toast.error("仙盟资金需为非负整数");
      return;
    }
    const payload: Record<string, unknown> = {};
    if (editForm.notice.trim() !== (g.notice ?? "")) payload.notice = editForm.notice.trim();
    if (editForm.innerNotice.trim() !== (g.innerNotice ?? "")) {
      payload.innerNotice = editForm.innerNotice.trim();
    }
    if (level !== g.level) payload.level = level;
    if (exp !== (g.exp ?? 0)) payload.exp = exp;
    if (funds !== (g.funds ?? 0)) payload.funds = funds;
    if (Object.keys(payload).length === 0) {
      toast.info("仙盟信息未发生变化");
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/guilds/${selectedGuildId}`, { method: "PATCH", body: payload });
      toast.success(`仙盟「${g.name}」信息已更新`);
      await loadDetail(selectedGuildId, false);
      setReloadKey((k) => k + 1);
    } catch (e) {
      toast.error(getErrorMessage(e, "保存仙盟信息失败"));
    } finally {
      setSaving(false);
    }
  };

  const handleDisband = async () => {
    if (!disbandTarget) return;
    const target = disbandTarget;
    setDisbandLoading(true);
    try {
      await apiRequest(`/guilds/${target.id}`, { method: "DELETE" });
      toast.success(`仙盟「${target.name}」已解散`);
      setDisbandTarget(null);
      if (selectedGuildId === target.id) closeGuild();
      setReloadKey((k) => k + 1);
    } catch (e) {
      toast.error(getErrorMessage(e, "解散仙盟失败"));
    } finally {
      setDisbandLoading(false);
    }
  };

  const rows = data?.items ?? [];
  const hasQuery = Boolean(debouncedQuery);

  return (
    <div>
      <PageHeader
        icon={Castle}
        title="仙盟管理"
        description="查看仙盟概况与成员名单，编辑仙盟公告、等级与资金，必要时解散违规仙盟。"
      />

      <Card className="overflow-hidden">
        <CardHeader className="gap-3 border-b">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Castle className="size-4" />
                仙盟列表
              </CardTitle>
              <CardDescription>
                点击任意仙盟可查看成员名单、编辑公告与等级，或执行解散操作。
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-64">
                <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
                <Input
                  className="pl-8"
                  placeholder="搜索仙盟名称 / ID / 盟主…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <Button
                variant="outline"
                size="icon"
                onClick={() => setReloadKey((k) => k + 1)}
                disabled={loading}
                aria-label="刷新仙盟列表"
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
              icon={Castle}
              title="没有找到符合条件的仙盟"
              description={hasQuery ? "请尝试更换搜索关键词。" : "当前服务器尚未建立任何仙盟。"}
            >
              {hasQuery ? (
                <Button variant="outline" size="sm" onClick={() => setQuery("")}>
                  清空搜索
                </Button>
              ) : null}
            </EmptyState>
          ) : (
            <div className={cn("relative", loading && "opacity-60 transition-opacity")}>
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="w-[90px]">仙盟 ID</TableHead>
                    <TableHead className="min-w-[160px]">仙盟名称</TableHead>
                    <TableHead className="w-[90px]">等级</TableHead>
                    <TableHead className="w-[110px]">人数</TableHead>
                    <TableHead className="w-[110px] text-right">资金</TableHead>
                    <TableHead className="min-w-[120px]">盟主</TableHead>
                    <TableHead className="min-w-[200px]">仙盟公告</TableHead>
                    <TableHead className="w-[150px] text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((g) => (
                    <TableRow
                      key={g.id}
                      className="cursor-pointer"
                      onClick={() => openGuild(g)}
                    >
                      <TableCell className="font-mono text-xs">{g.id}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <div className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-md border">
                            <Castle className="size-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="max-w-[180px] truncate font-medium">{g.name}</p>
                            <p className="text-muted-foreground text-[11px]">
                              {g.simpleName || "—"} · 创建于 {formatTimestamp(g.createTime)}
                            </p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">Lv.{g.level}</Badge>
                      </TableCell>
                      <TableCell>
                        <span className="font-mono text-xs">{g.memberCount ?? 0}</span>
                        <span className="text-muted-foreground text-xs">
                          {" "}/ {g.maxMembers ?? 100}
                        </span>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs">
                        {formatCompactNumber(g.funds ?? 0)}
                      </TableCell>
                      <TableCell>
                        <span className="text-sm">{g.presidentName || "—"}</span>
                        {g.presidentRoleId ? (
                          <span className="text-muted-foreground ml-1 font-mono text-[11px]">
                            #{g.presidentRoleId}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <p
                          className="text-muted-foreground max-w-[240px] truncate text-xs"
                          title={g.notice}
                        >
                          {g.notice || "—"}
                        </p>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              openGuild(g, "members");
                            }}
                          >
                            <Eye className="size-3.5" />
                            成员
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              openGuild(g, "edit");
                            }}
                          >
                            <Pencil className="size-3.5" />
                            编辑
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="解散仙盟"
                            title="解散仙盟"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDisbandTarget({
                                id: g.id,
                                name: g.name,
                                memberCount: g.memberCount ?? 0,
                              });
                            }}
                          >
                            <Trash2 className="text-destructive size-3.5" />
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
      </Card>

      {/* 仙盟详情 Dialog */}
      <Dialog
        open={detailOpen}
        onOpenChange={(open) => {
          if (!open && (saving || disbandLoading)) return;
          if (open) setDetailOpen(true);
          else closeGuild();
        }}
      >
        <DialogContent className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
          <DialogHeader className="border-b px-6 py-4 pr-12">
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <Castle className="size-4" />
              {detail?.guild.name ?? (detailLoading ? "正在加载仙盟…" : `仙盟 #${selectedGuildId ?? ""}`)}
              {detail ? (
                <>
                  <Badge variant="outline" className="font-mono text-[11px]">
                    ID {detail.guild.id}
                  </Badge>
                  <Badge variant="gold">Lv.{detail.guild.level}</Badge>
                </>
              ) : null}
            </DialogTitle>
            <DialogDescription>
              {detail
                ? `盟主：${detail.guild.presidentName || "—"} · 成员 ${detail.guild.memberCount ?? detail.members.length} 人 · 资金 ${formatCompactNumber(detail.guild.funds ?? 0)} · 创建于 ${formatTimestamp(detail.guild.createTime)}`
                : "查看成员名单与仙盟设置。"}
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto px-6 py-4">
            {detailError ? (
              <ErrorBanner
                message={detailError}
                onRetry={() => selectedGuildId !== null && void loadDetail(selectedGuildId)}
              />
            ) : detailLoading || !detail ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="bg-muted/50 h-20 animate-pulse rounded-lg" />
                  ))}
                </div>
                <TableSkeleton rows={6} cols={5} />
              </div>
            ) : (
              <>
                <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <GuildStat label="仙盟等级" value={`Lv.${detail.guild.level}`} />
                  <GuildStat
                    label="成员人数"
                    value={`${detail.guild.memberCount ?? detail.members.length} / ${detail.guild.maxMembers ?? 100}`}
                  />
                  <GuildStat label="仙盟资金" value={formatCompactNumber(detail.guild.funds ?? 0)} />
                  <GuildStat label="仙盟经验" value={formatCompactNumber(detail.guild.exp ?? 0)} />
                </div>

                <Tabs
                  value={detailTab}
                  onValueChange={(v) => setDetailTab(v as "members" | "edit")}
                >
                  <TabsList className="mb-3">
                    <TabsTrigger value="members" className="gap-1.5">
                      <Users className="size-4" />
                      成员列表（{detail.members.length}）
                    </TabsTrigger>
                    <TabsTrigger value="edit" className="gap-1.5">
                      <Pencil className="size-4" />
                      编辑仙盟
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="members">
                    {detail.members.length === 0 ? (
                      <EmptyState
                        icon={Users}
                        title="暂无成员"
                        description="该仙盟当前没有任何成员记录。"
                      />
                    ) : (
                      <ScrollArea className="max-h-[380px] rounded-lg border">
                        <Table>
                          <TableHeader>
                            <TableRow className="bg-muted/40 hover:bg-muted/40">
                              <TableHead className="w-[100px]">角色 ID</TableHead>
                              <TableHead className="min-w-[140px]">道号</TableHead>
                              <TableHead className="w-[110px]">职位</TableHead>
                              <TableHead className="w-[80px] text-right">境界</TableHead>
                              <TableHead className="w-[110px] text-right">战力</TableHead>
                              <TableHead className="w-[160px]">加入时间</TableHead>
                              <TableHead className="w-[80px]">状态</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {detail.members.map((m: GuildMemberRow) => (
                              <TableRow key={m.roleId}>
                                <TableCell className="font-mono text-xs">{m.roleId}</TableCell>
                                <TableCell>
                                  <span className="font-medium">{m.name || "无名道友"}</span>
                                </TableCell>
                                <TableCell>
                                  <Badge
                                    variant={
                                      m.position === 1
                                        ? "gold"
                                        : m.position === 2 || m.position === 3
                                          ? "info"
                                          : "outline"
                                    }
                                  >
                                    {m.position === 1 ? (
                                      <Crown className="size-3" />
                                    ) : null}
                                    {m.position === 1 ? "盟主" : m.positionName || "成员"}
                                  </Badge>
                                </TableCell>
                                <TableCell className="text-right font-mono text-xs">
                                  {m.realm ?? "—"}
                                </TableCell>
                                <TableCell className="text-right font-mono text-xs">
                                  {formatCompactNumber(m.combatPower ?? m.battleScore ?? 0)}
                                </TableCell>
                                <TableCell className="text-muted-foreground text-xs">
                                  {formatTimestamp(m.joinTimestamp)}
                                </TableCell>
                                <TableCell>
                                  {m.online ? (
                                    <Badge variant="success">在线</Badge>
                                  ) : (
                                    <Badge variant="secondary">离线</Badge>
                                  )}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </ScrollArea>
                    )}
                  </TabsContent>

                  <TabsContent value="edit">
                    <div className="space-y-4 rounded-lg border p-4">
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="space-y-1.5">
                          <Label htmlFor="guild-level">仙盟等级（1-100）</Label>
                          <Input
                            id="guild-level"
                            inputMode="numeric"
                            value={editForm.level}
                            onChange={(e) =>
                              setEditForm((f) => ({
                                ...f,
                                level: e.target.value.replace(/[^\d]/g, ""),
                              }))
                            }
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="guild-exp">仙盟经验</Label>
                          <Input
                            id="guild-exp"
                            inputMode="numeric"
                            value={editForm.exp}
                            onChange={(e) =>
                              setEditForm((f) => ({
                                ...f,
                                exp: e.target.value.replace(/[^\d]/g, ""),
                              }))
                            }
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="guild-funds">仙盟资金</Label>
                          <Input
                            id="guild-funds"
                            inputMode="numeric"
                            value={editForm.funds}
                            onChange={(e) =>
                              setEditForm((f) => ({
                                ...f,
                                funds: e.target.value.replace(/[^\d]/g, ""),
                              }))
                            }
                          />
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="guild-notice">对外公告</Label>
                        <Textarea
                          id="guild-notice"
                          rows={3}
                          maxLength={300}
                          placeholder="展示在仙盟主页的公告内容"
                          value={editForm.notice}
                          onChange={(e) =>
                            setEditForm((f) => ({ ...f, notice: e.target.value }))
                          }
                        />
                        <p className="text-muted-foreground text-right text-[11px]">
                          {editForm.notice.length} / 300
                        </p>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="guild-inner-notice">内部公告</Label>
                        <Textarea
                          id="guild-inner-notice"
                          rows={3}
                          maxLength={300}
                          placeholder="仅仙盟成员可见的内部公告"
                          value={editForm.innerNotice}
                          onChange={(e) =>
                            setEditForm((f) => ({ ...f, innerNotice: e.target.value }))
                          }
                        />
                        <p className="text-muted-foreground text-right text-[11px]">
                          {editForm.innerNotice.length} / 300
                        </p>
                      </div>
                      <Separator />
                      <div className="flex justify-end">
                        <Button onClick={() => void handleSave()} disabled={saving}>
                          {saving ? (
                            <Loader2 className="size-4 animate-spin" />
                          ) : (
                            <Save className="size-4" />
                          )}
                          保存仙盟信息
                        </Button>
                      </div>
                    </div>
                  </TabsContent>
                </Tabs>
              </>
            )}
          </div>

          <DialogFooter className="flex-row items-center justify-between border-t px-6 py-3 sm:justify-between">
            <Button
              variant="destructive"
              size="sm"
              disabled={!detail || detailLoading}
              onClick={() => {
                if (!detail) return;
                setDisbandTarget({
                  id: detail.guild.id,
                  name: detail.guild.name,
                  memberCount: detail.guild.memberCount ?? detail.members.length,
                });
              }}
            >
              <Trash2 className="size-3.5" />
              解散仙盟
            </Button>
            <Button variant="outline" onClick={closeGuild}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 解散二次确认 */}
      <ConfirmDialog
        open={Boolean(disbandTarget)}
        onOpenChange={(open) => {
          if (!open && !disbandLoading) setDisbandTarget(null);
        }}
        title="确认解散该仙盟？"
        description={
          <div className="space-y-2 text-sm">
            <p>
              即将解散仙盟{" "}
              <strong className="text-destructive">
                「{disbandTarget?.name ?? ""}」
              </strong>
              （ID {disbandTarget?.id ?? ""}，当前 {disbandTarget?.memberCount ?? 0} 名成员）。</p>
            <Alert variant="destructive" className="py-2">
              <AlertTriangle className="size-4" />
              <AlertTitle className="text-xs">此操作不可撤销</AlertTitle>
              <AlertDescription className="text-xs">
                解散后仙盟数据与成员关系将被永久移除，请务必确认。
              </AlertDescription>
            </Alert>
          </div>
        }
        confirmLabel="确认解散仙盟"
        destructive
        loading={disbandLoading}
        onConfirm={handleDisband}
      />
    </div>
  );
}

function GuildStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-muted/35 rounded-lg border px-3 py-2.5">
      <p className="text-muted-foreground text-[11px]">{label}</p>
      <p className="mt-0.5 truncate font-mono text-sm font-semibold">{value}</p>
    </div>
  );
}
