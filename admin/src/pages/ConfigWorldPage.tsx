import * as React from "react";
import {
  BookOpen,
  CheckCircle2,
  CircleSlash,
  Cpu,
  Database,
  FileJson,
  FolderTree,
  Globe2,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Server,
  Table2,
  XCircle,
} from "lucide-react";

import { apiRequest, getErrorMessage } from "@/lib/api";
import { cn, formatBytes, formatCompactNumber, formatTimestamp } from "@/lib/utils";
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
import {
  CollapsibleSection,
  EmptyState,
  ErrorBanner,
  JsonViewer,
  PageHeader,
  PaginationBar,
  TableSkeleton,
  useDebouncedValue,
} from "@/components/features/shared";
import type {
  ConfigTableData,
  ConfigTableListData,
  ConfigTableMeta,
  ServerConfigData,
  WorldData,
} from "@/components/features/types";

const TABLE_PAGE_SIZE = 20;

const EFFECTIVE_LABELS: Record<string, string> = {
  port: "服务端口",
  host: "监听地址",
  panelPort: "面板端口",
  protoDir: "协议目录",
  protoPath: "协议文件",
  registryPath: "协议注册表",
  configTablesDir: "配置表目录",
  dataDir: "数据目录",
  savesDir: "角色存档目录",
  logDir: "日志目录",
  accountsPath: "账号数据文件",
  sessionsPath: "会话数据文件",
  chatDataPath: "聊天数据文件",
  worldStatePath: "世界状态文件",
  guildsPath: "仙盟数据文件",
  adminDistDir: "管理端构建目录",
  adminDistExists: "管理端构建产物",
};

const WORLD_SECTION_LABELS: Record<string, string> = {
  version: "数据版本",
  nextId: "全局自增 ID",
  rallies: "集结记录",
  favorites: "收藏关系",
  assist: "协防记录",
  help: "仙盟互助",
  throne: "王座争夺",
  season: "赛季数据",
  gvg: "GVG 玩法",
  peakArena: "巅峰竞技",
  transfer: "转服数据",
  bid: "竞价拍卖",
  bidOrders: "拍卖订单",
  redPackets: "红包记录",
  shareActions: "分享行为",
};

export default function ConfigWorldPage() {
  return (
    <div>
      <PageHeader
        icon={Database}
        title="配置与世界"
        description="浏览 server/config_tables 配置表以查询道具/装备/境界 ID，并查看服务配置与世界共享状态。"
      />

      <Tabs defaultValue="tables">
        <TabsList className="mb-4">
          <TabsTrigger value="tables" className="gap-1.5">
            <BookOpen className="size-4" />
            配置表浏览器
          </TabsTrigger>
          <TabsTrigger value="world" className="gap-1.5">
            <Globe2 className="size-4" />
            服务配置与世界状态
          </TabsTrigger>
        </TabsList>

        <TabsContent value="tables">
          <TablesBrowser />
        </TabsContent>
        <TabsContent value="world">
          <ConfigAndWorld />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ========================================================================== */
/*                               配置表浏览器                                 */
/* ========================================================================== */

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function TablesBrowser() {
  const [tables, setTables] = React.useState<ConfigTableMeta[]>([]);
  const [tableDir, setTableDir] = React.useState("");
  const [tablesLoading, setTablesLoading] = React.useState(true);
  const [tablesError, setTablesError] = React.useState("");
  const [listFilter, setListFilter] = React.useState("");

  const [selected, setSelected] = React.useState("");
  const [keyword, setKeyword] = React.useState("");
  const [exactId, setExactId] = React.useState("");
  const debouncedKeyword = useDebouncedValue(keyword.trim(), 350);
  const [page, setPage] = React.useState(1);
  const [reloadKey, setReloadKey] = React.useState(0);

  const [tableData, setTableData] = React.useState<ConfigTableData | null>(null);
  const [tableLoading, setTableLoading] = React.useState(false);
  const [tableError, setTableError] = React.useState("");
  const [showAllColumns, setShowAllColumns] = React.useState(false);

  const loadTables = React.useCallback(async () => {
    setTablesLoading(true);
    setTablesError("");
    try {
      const res = await apiRequest<ConfigTableListData>("/tables");
      const items = Array.isArray(res.items) ? res.items.slice() : [];
      items.sort((a, b) => a.name.localeCompare(b.name));
      setTables(items);
      setTableDir(res.dir || "");
      setSelected((prev) => {
        if (prev && items.some((t) => t.name === prev)) return prev;
        const preferred =
          items.find((t) => t.name === "item_tbitems") ??
          items.find((t) => /item/i.test(t.name)) ??
          items[0];
        return preferred?.name ?? "";
      });
    } catch (e) {
      setTablesError(getErrorMessage(e, "加载配置表列表失败"));
    } finally {
      setTablesLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadTables();
  }, [loadTables]);

  const loadTable = React.useCallback(async () => {
    if (!selected) return;
    setTableLoading(true);
    setTableError("");
    try {
      const res = await apiRequest<ConfigTableData>(
        `/tables/${encodeURIComponent(selected)}`,
        {
          params: {
            page,
            pageSize: TABLE_PAGE_SIZE,
            q: exactId.trim() ? undefined : debouncedKeyword || undefined,
            id: exactId.trim() || undefined,
          },
        }
      );
      setTableData({
        name: res.name || selected,
        total: Number(res.total) || 0,
        page: Number(res.page) || page,
        pageSize: Number(res.pageSize) || TABLE_PAGE_SIZE,
        totalPages: Number(res.totalPages) || 1,
        columns: Array.isArray(res.columns) ? res.columns : [],
        rows: Array.isArray(res.rows) ? res.rows : [],
      });
    } catch (e) {
      setTableError(getErrorMessage(e, `读取配置表 ${selected} 失败`));
      setTableData(null);
    } finally {
      setTableLoading(false);
    }
  }, [selected, page, debouncedKeyword, exactId]);

  React.useEffect(() => {
    void loadTable();
  }, [loadTable, reloadKey]);

  React.useEffect(() => {
    setPage(1);
  }, [selected, debouncedKeyword, exactId]);

  const filteredTables = React.useMemo(() => {
    const kw = listFilter.trim().toLowerCase();
    if (!kw) return tables;
    return tables.filter((t) => t.name.toLowerCase().includes(kw));
  }, [tables, listFilter]);

  const columns = React.useMemo(() => {
    if (!tableData) return [];
    const cols = tableData.columns.length > 0 ? tableData.columns : [];
    if (cols.length > 0) return cols;
    const set = new Set<string>();
    tableData.rows.slice(0, 20).forEach((r) => Object.keys(r).forEach((k) => set.add(k)));
    return Array.from(set);
  }, [tableData]);

  const visibleColumns = showAllColumns ? columns : columns.slice(0, 10);
  const selectedMeta = tables.find((t) => t.name === selected);

  return (
    <div className="grid gap-4 lg:grid-cols-[290px_minmax(0,1fr)]">
      {/* 左侧表列表 */}
      <Card className="flex flex-col overflow-hidden lg:sticky lg:top-4 lg:max-h-[calc(100svh-7rem)]">
        <CardHeader className="gap-2 border-b pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <FolderTree className="size-4" />
            配置表目录
            <Badge variant="secondary" className="ml-auto font-mono text-[10px]">
              {tables.length}
            </Badge>
          </CardTitle>
          {tableDir ? (
            <CardDescription className="truncate font-mono text-[11px]" title={tableDir}>
              {tableDir}
            </CardDescription>
          ) : null}
          <div className="relative">
            <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
            <Input
              className="h-8 pl-8 text-xs"
              placeholder="筛选表名，如 item / guild…"
              value={listFilter}
              onChange={(e) => setListFilter(e.target.value)}
            />
          </div>
        </CardHeader>
        <CardContent className="min-h-0 flex-1 p-0">
          {tablesError ? (
            <div className="p-3">
              <ErrorBanner message={tablesError} onRetry={() => void loadTables()} />
            </div>
          ) : tablesLoading ? (
            <div className="space-y-2 p-3">
              {Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="bg-muted/50 h-9 animate-pulse rounded-md" />
              ))}
            </div>
          ) : filteredTables.length === 0 ? (
            <EmptyState
              icon={Database}
              title="没有匹配的配置表"
              description="请尝试更换筛选关键词。"
              className="py-10"
            />
          ) : (
            <ScrollArea className="h-[520px] lg:h-[calc(100svh-17rem)]">
              <div className="space-y-0.5 p-2">
                {filteredTables.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() => {
                      setSelected(t.name);
                      setKeyword("");
                      setExactId("");
                      setShowAllColumns(false);
                      setTableData(null);
                    }}
                    className={cn(
                      "w-full rounded-md px-2.5 py-1.5 text-left transition-colors",
                      selected === t.name
                        ? "bg-primary text-primary-foreground"
                        : "hover:bg-accent"
                    )}
                    title={`${t.file} · ${formatBytes(t.bytes)}`}
                  >
                    <p className="truncate text-xs font-medium">{t.name.replace(/\.json$/i, "")}</p>
                    <p
                      className={cn(
                        "mt-0.5 truncate font-mono text-[10px]",
                        selected === t.name
                          ? "text-primary-foreground/75"
                          : "text-muted-foreground"
                      )}
                    >
                      {formatBytes(t.bytes)}
                    </p>
                  </button>
                ))}
              </div>
            </ScrollArea>
          )}
        </CardContent>
      </Card>

      {/* 右侧表格预览 */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="gap-3 border-b">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                <Table2 className="size-4 shrink-0" />
                <span className="truncate font-mono">{selected || "请选择配置表"}</span>
                {tableData ? (
                  <Badge variant="secondary" className="font-mono text-[10px]">
                    {formatCompactNumber(tableData.total)} 行
                  </Badge>
                ) : null}
              </CardTitle>
              <CardDescription className="mt-1 text-xs">
                {selectedMeta
                  ? `${selectedMeta.file} · ${formatBytes(selectedMeta.bytes)} · 更新于 ${formatTimestamp(selectedMeta.modifiedAt)}`
                  : "从左侧目录选择一张配置表以预览内容"}
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setReloadKey((k) => k + 1)}
              disabled={!selected || tableLoading}
            >
              <RefreshCw className={cn("size-3.5", tableLoading && "animate-spin")} />
              刷新
            </Button>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
              <Input
                className="pl-8"
                placeholder="搜索配置内容关键词（名称 / 描述）…"
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  setExactId("");
                }}
                disabled={!selected}
              />
            </div>
            <Input
              className="sm:w-44"
              placeholder="按 ID 精确查询"
              inputMode="numeric"
              value={exactId}
              onChange={(e) => {
                setExactId(e.target.value.replace(/[^\d]/g, ""));
                setKeyword("");
              }}
              disabled={!selected}
            />
            {columns.length > 10 ? (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => setShowAllColumns((v) => !v)}
              >
                {showAllColumns ? "仅看核心列" : `显示全部 ${columns.length} 列`}
              </Button>
            ) : null}
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {!selected ? (
            <EmptyState
              icon={Database}
              title="请选择配置表"
              description="从左侧目录中选择一张配置表，即可搜索与分页预览其内容。"
            />
          ) : tableError ? (
            <div className="p-4">
              <ErrorBanner message={tableError} onRetry={() => void loadTable()} />
            </div>
          ) : tableLoading && !tableData ? (
            <TableSkeleton rows={10} cols={6} />
          ) : !tableData || tableData.rows.length === 0 ? (
            <EmptyState
              icon={Table2}
              title="没有匹配的配置记录"
              description={
                keyword || exactId
                  ? "可尝试更换关键词或确认精确 ID 是否存在。"
                  : "该配置表为空。"
              }
            >
              {keyword || exactId ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setKeyword("");
                    setExactId("");
                  }}
                >
                  清空查询条件
                </Button>
              ) : null}
            </EmptyState>
          ) : (
            <div className={cn("relative", tableLoading && "opacity-60 transition-opacity")}>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      {visibleColumns.map((col) => (
                        <TableHead key={col} className="font-mono text-[11px] whitespace-nowrap">
                          {col}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {tableData.rows.map((row, idx) => (
                      <TableRow key={String(row.id ?? row.Id ?? idx)}>
                        {visibleColumns.map((col) => {
                          const raw = row[col];
                          const text = cellText(raw);
                          const isName = col === "name";
                          const displayName =
                            isName && typeof row._displayName === "string" ? row._displayName : "";
                          const isDesc = col === "des" || col === "desc";
                          const displayDesc =
                            isDesc && typeof row._desc === "string" ? row._desc : "";
                          return (
                            <TableCell
                              key={col}
                              className="max-w-[240px] py-2 align-top font-mono text-[11.5px]"
                              title={text}
                            >
                              {displayName ? (
                                <div className="font-sans">
                                  <p className="truncate font-medium">{displayName}</p>
                                  <p className="text-muted-foreground truncate text-[10px]">
                                    {text}
                                  </p>
                                </div>
                              ) : displayDesc ? (
                                <div className="font-sans">
                                  <p className="line-clamp-2">{displayDesc}</p>
                                </div>
                              ) : (
                                <span className="block truncate">{text}</span>
                              )}
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {!showAllColumns && columns.length > 10 ? (
                <div className="text-muted-foreground border-t bg-muted/20 px-4 py-2 text-[11px]">
                  当前仅显示前 10 列，共 {columns.length} 列。点击右上角「显示全部 {columns.length} 列」查看完整字段。
                </div>
              ) : null}
              <PaginationBar
                page={tableData.page}
                pageSize={tableData.pageSize}
                total={tableData.total}
                totalPages={tableData.totalPages}
                onPageChange={setPage}
                disabled={tableLoading}
              />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/* ========================================================================== */
/*                            服务配置与世界状态                              */
/* ========================================================================== */

function ConfigAndWorld() {
  const [config, setConfig] = React.useState<ServerConfigData | null>(null);
  const [configLoading, setConfigLoading] = React.useState(true);
  const [configError, setConfigError] = React.useState("");

  const [world, setWorld] = React.useState<WorldData | null>(null);
  const [worldLoading, setWorldLoading] = React.useState(true);
  const [worldError, setWorldError] = React.useState("");

  const loadConfig = React.useCallback(async () => {
    setConfigLoading(true);
    setConfigError("");
    try {
      const res = await apiRequest<ServerConfigData>("/config");
      setConfig(res && typeof res === "object" ? res : {});
    } catch (e) {
      setConfigError(getErrorMessage(e, "加载服务配置失败"));
    } finally {
      setConfigLoading(false);
    }
  }, []);

  const loadWorld = React.useCallback(async () => {
    setWorldLoading(true);
    setWorldError("");
    try {
      const res = await apiRequest<WorldData>("/world");
      setWorld(res && typeof res === "object" ? res : {});
    } catch (e) {
      setWorldError(getErrorMessage(e, "加载世界状态失败"));
    } finally {
      setWorldLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadConfig();
    void loadWorld();
  }, [loadConfig, loadWorld]);

  const effective = config?.effective ?? {};
  const runtime = config?.runtime ?? {};
  const worldState = world?.state ?? {};
  const worldSections = React.useMemo(
    () =>
      Object.entries(worldState).filter(
        ([k]) => k !== "version" && k !== "nextId"
      ),
    [worldState]
  );

  const summaryEntries = React.useMemo(() => {
    if (world?.summary && typeof world.summary === "object") {
      return Object.entries(world.summary).map(([k, v]) => ({
        key: k,
        label: WORLD_SECTION_LABELS[k] ?? k,
        value:
          typeof v === "number" || typeof v === "string"
            ? String(v)
            : Array.isArray(v)
              ? `${v.length} 项`
              : v && typeof v === "object"
                ? `${Object.keys(v as Record<string, unknown>).length} 项`
                : "—",
      }));
    }
    return [];
  }, [world]);

  return (
    <div className="space-y-4">
      {/* 服务配置 */}
      <Card>
        <CardHeader className="gap-2 border-b">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Server className="size-4" />
                服务配置
              </CardTitle>
              <CardDescription className="mt-1">
                服务端口、路径配置与运行时信息（配置内容已由后端脱敏）。
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadConfig()}
              disabled={configLoading}
            >
              <RefreshCw className={cn("size-3.5", configLoading && "animate-spin")} />
              刷新配置
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4 pt-4">
          {configError ? (
            <ErrorBanner message={configError} onRetry={() => void loadConfig()} />
          ) : configLoading && !config ? (
            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="bg-muted/50 h-18 animate-pulse rounded-lg" />
                ))}
              </div>
              <div className="bg-muted/50 h-44 animate-pulse rounded-lg" />
            </div>
          ) : config ? (
            <>
              {/* 关键运行时卡片 */}
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <ConfigStat
                  icon={Server}
                  label="主服务监听"
                  value={`${String(effective.host ?? "—")}:${String(effective.port ?? "—")}`}
                />
                <ConfigStat icon={Globe2} label="面板端口" value={String(effective.panelPort ?? "—")} />
                <ConfigStat
                  icon={Cpu}
                  label="Node 运行时"
                  value={`${String(runtime.nodeVersion ?? "—")} · ${String(runtime.platform ?? "")} ${String(runtime.arch ?? "")}`}
                />
                <ConfigStat
                  icon={HardDrive}
                  label="进程 PID"
                  value={runtime.pid !== undefined ? `PID ${runtime.pid}` : "—"}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted-foreground">配置文件：</span>
                <code className="bg-muted rounded px-1.5 py-0.5 text-[11px]">
                  {config.configFile || "—"}
                </code>
                {config.configLocalExists ? (
                  <Badge variant="info">
                    <CheckCircle2 className="size-3" />
                    已加载 config.local.json
                  </Badge>
                ) : (
                  <Badge variant="outline">
                    <CircleSlash className="size-3" />
                    无本地覆盖配置
                  </Badge>
                )}
                {effective.adminDistExists ? (
                  <Badge variant="success">
                    <CheckCircle2 className="size-3" />
                    管理端构建产物就绪
                  </Badge>
                ) : (
                  <Badge variant="warning">
                    <XCircle className="size-3" />
                    管理端尚未构建
                  </Badge>
                )}
              </div>

              {Array.isArray(config.configSources) && config.configSources.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-muted-foreground text-xs font-medium">配置来源（后覆盖前）</p>
                  <ul className="space-y-1">
                    {config.configSources.map((src, i) => (
                      <li
                        key={`${src}-${i}`}
                        className="bg-muted/35 rounded border px-2.5 py-1.5 font-mono text-[11px] break-all"
                      >
                        {i + 1}. {src}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <Separator />

              <div>
                <p className="mb-2 flex items-center gap-1.5 text-sm font-medium">
                  <FolderTree className="size-4" />
                  生效路径与端口
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {Object.entries(effective).map(([key, value]) => (
                    <div
                      key={key}
                      className="bg-muted/30 flex items-start justify-between gap-3 rounded-md border px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium">{EFFECTIVE_LABELS[key] ?? key}</p>
                        <p className="text-muted-foreground font-mono text-[10px]">
                          effective.{key}
                        </p>
                      </div>
                      <div className="min-w-0 max-w-[60%] text-right">
                        {typeof value === "boolean" ? (
                          value ? (
                            <Badge variant="success">是</Badge>
                          ) : (
                            <Badge variant="secondary">否</Badge>
                          )
                        ) : (
                          <span
                            className="block truncate font-mono text-[11px]"
                            title={String(value ?? "—")}
                          >
                            {String(value ?? "—")}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {config.rawConfig && Object.keys(config.rawConfig).length > 0 ? (
                <CollapsibleSection
                  title="原始 config.json（脱敏）"
                  description="点击展开查看服务端原始配置 JSON。"
                >
                  <JsonViewer value={config.rawConfig} filename="config.json" maxHeight={360} />
                </CollapsibleSection>
              ) : null}
            </>
          ) : null}
        </CardContent>
      </Card>

      {/* 世界状态 */}
      <Card>
        <CardHeader className="gap-2 border-b">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Globe2 className="size-4" />
                世界状态
                <span className="text-muted-foreground font-mono text-xs font-normal">
                  world_state.json
                </span>
              </CardTitle>
              <CardDescription className="mt-1">
                跨账号共享的玩法状态：集结、王座、赛季、GVG、转服、拍卖与红包记录等。
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadWorld()}
              disabled={worldLoading}
            >
              <RefreshCw className={cn("size-3.5", worldLoading && "animate-spin")} />
              刷新世界状态
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4 pt-4">
          {worldError ? (
            <ErrorBanner message={worldError} onRetry={() => void loadWorld()} />
          ) : worldLoading && !world ? (
            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="bg-muted/50 h-18 animate-pulse rounded-lg" />
                ))}
              </div>
              <div className="bg-muted/50 h-52 animate-pulse rounded-lg" />
            </div>
          ) : world ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted-foreground">数据文件：</span>
                <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-[11px] break-all">
                  {world.path || "—"}
                </code>
                <Badge variant="outline">
                  更新于 {formatTimestamp(world.updatedAt)}
                </Badge>
                {typeof worldState.version === "number" ? (
                  <Badge variant="secondary">version {String(worldState.version)}</Badge>
                ) : null}
              </div>

              {summaryEntries.length > 0 ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                  {summaryEntries.map((s) => (
                    <div key={s.key} className="bg-muted/35 rounded-lg border px-3 py-2">
                      <p className="text-muted-foreground truncate text-[11px]">
                        {s.label}
                        <span className="ml-1 font-mono opacity-60">.{s.key}</span>
                      </p>
                      <p className="mt-0.5 truncate font-mono text-sm font-semibold" title={s.value}>
                        {s.value}
                      </p>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">结构化分区</p>
                  <span className="text-muted-foreground text-[11px]">
                    共 {worldSections.length} 个顶层分区，展开即可查看格式化 JSON
                  </span>
                </div>
                {worldLoading ? (
                  <div className="text-muted-foreground flex items-center gap-2 py-2 text-xs">
                    <Loader2 className="size-3.5 animate-spin" />
                    正在刷新世界状态…
                  </div>
                ) : null}
                {worldSections.length === 0 ? (
                  <EmptyState
                    icon={Globe2}
                    title="世界状态为空"
                    description="world_state.json 暂无跨服共享数据。"
                  />
                ) : (
                  <div className="grid gap-2 lg:grid-cols-2">
                    {worldSections.map(([key, value]) => (
                      <WorldSectionCard
                        key={key}
                        name={key}
                        label={WORLD_SECTION_LABELS[key] ?? key}
                        value={value}
                      />
                    ))}
                  </div>
                )}
              </div>

              <Separator />

              <CollapsibleSection
                title="完整世界状态 JSON"
                description={`world_state.json 完整对象（${Object.keys(worldState).length} 个顶层字段）`}
              >
                <JsonViewer value={worldState} filename="world_state.json" maxHeight={480} />
              </CollapsibleSection>
            </>
          ) : null}
        </CardContent>
      </Card>

      <Alert className="border-dashed">
        <Info className="size-4" />
        <AlertTitle className="text-xs">只读提示</AlertTitle>
        <AlertDescription className="text-xs">
          配置表与 world_state.json 在本页面仅供查询参考，所有修改请通过游戏内玩法或服务端运维流程完成。
        </AlertDescription>
      </Alert>
    </div>
  );
}

function ConfigStat({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
}) {
  return (
    <div className="bg-muted/35 flex items-center gap-2.5 rounded-lg border px-3 py-2.5">
      <div className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-md">
        <Icon className="size-4" />
      </div>
      <div className="min-w-0">
        <p className="text-muted-foreground text-[11px]">{label}</p>
        <p className="truncate font-mono text-xs font-semibold" title={value}>
          {value}
        </p>
      </div>
    </div>
  );
}

function describeValue(value: unknown): { badge: string; preview: string } {
  if (Array.isArray(value)) {
    return { badge: `数组 · ${value.length}`, preview: `${value.length} 条记录` };
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    return { badge: `对象 · ${keys.length} 键`, preview: keys.slice(0, 6).join("、") || "空对象" };
  }
  return { badge: typeof value, preview: String(value ?? "—") };
}

function WorldSectionCard({
  name,
  label,
  value,
}: {
  name: string;
  label: string;
  value: unknown;
}) {
  const { badge, preview } = describeValue(value);
  return (
    <CollapsibleSection
      title={`${label} · ${name}`}
      description={preview}
      right={<Badge variant="outline" className="font-mono text-[10px]">{badge}</Badge>}
    >
      <JsonViewer value={value} filename={`world_state.${name}.json`} maxHeight={340} />
    </CollapsibleSection>
  );
}
