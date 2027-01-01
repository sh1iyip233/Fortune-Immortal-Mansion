import * as React from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  CircleAlert,
  Clock3,
  Cpu,
  Info,
  Inbox,
  MemoryStick,
  Radio,
  RefreshCw,
  Server,
  Sparkles,
  Swords,
  TrendingUp,
  UserRoundCheck,
  Users,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts";

import { api, getErrorMessage } from "@/lib/api";
import {
  cn,
  formatBytes,
  formatCompactNumber,
  formatDuration,
} from "@/lib/utils";
import type {
  OnlinePlayer,
  OverviewData,
  OverviewStats,
  TrendPoint,
} from "@/types/admin";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { NAV_ITEMS } from "@/components/layout/nav";

/* -------------------------------------------------------------------------- */
/*                                  工具                                     */
/* -------------------------------------------------------------------------- */

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (Math.abs(value) >= 1_000_000) return formatCompactNumber(value);
  return value.toLocaleString("zh-CN");
}

function realmLabel(p: Pick<OnlinePlayer, "realm" | "realmName" | "level">): string {
  if (p.realmName) return p.realmName;
  if (p.realm > 0) return `境界 ${p.realm}`;
  return `Lv.${p.level || 1}`;
}

const AVATAR_TONES = [
  "bg-primary/15 text-primary",
  "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  "bg-violet-500/15 text-violet-600 dark:text-violet-400",
  "bg-rose-500/15 text-rose-600 dark:text-rose-400",
];

function buildFallbackTrend(online: number, windowMinutes: number): TrendPoint[] {
  const now = new Date();
  const points: TrendPoint[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getTime() - i * (windowMinutes / 12) * 60_000);
    points.push({
      label: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
      online,
      requests: 0,
    });
  }
  return points;
}

/* -------------------------------------------------------------------------- */
/*                             图表自定义提示框                               */
/* -------------------------------------------------------------------------- */

interface ChartTooltipItem {
  name?: unknown;
  value?: unknown;
  color?: unknown;
  dataKey?: unknown;
}

function ChartTooltip(props: {
  active?: boolean;
  payload?: readonly ChartTooltipItem[];
  label?: string | number;
}) {
  const { active, payload, label } = props;
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="bg-popover/95 text-popover-foreground rounded-lg border px-3 py-2 text-xs shadow-xl backdrop-blur">
      {label !== undefined && (
        <div className="mb-1.5 font-medium">{label}</div>
      )}
      <div className="space-y-1">
        {payload.map((entry, idx) => (
          <div key={idx} className="flex items-center gap-2">
            <span
              className="size-2 shrink-0 rounded-full"
              style={{
                background:
                  typeof entry.color === "string" ? entry.color : "var(--chart-1)",
              }}
            />
            <span className="text-muted-foreground">
              {String(entry.name ?? entry.dataKey ?? "")}
            </span>
            <span className="ml-auto pl-4 font-medium tabular-nums">
              {typeof entry.value === "number"
                ? entry.value.toLocaleString("zh-CN")
                : String(entry.value ?? "—")}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                KPI 统计卡片                                */
/* -------------------------------------------------------------------------- */

interface KpiCardProps {
  label: string;
  value: number;
  unit?: string;
  hint: string;
  icon: LucideIcon;
  accent: string;
  footnote: React.ReactNode;
  delay?: number;
  loading?: boolean;
}

function KpiCard({
  label,
  value,
  unit,
  hint,
  icon: Icon,
  accent,
  footnote,
  delay = 0,
  loading,
}: KpiCardProps) {
  return (
    <Card
      className="animate-fade-in-up group relative gap-0 overflow-hidden py-5 shadow-[var(--shadow-card)] transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[var(--shadow-float)]"
      style={{ animationDelay: `${delay}ms` }}
    >
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute -top-14 -right-12 size-36 rounded-full opacity-45 blur-2xl transition-opacity duration-500 group-hover:opacity-70",
          accent
        )}
      />
      <CardContent className="relative px-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
              <span>{label}</span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={hint}
                    className="text-muted-foreground/60 hover:text-foreground inline-flex transition-colors"
                  >
                    <Info className="size-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">{hint}</TooltipContent>
              </Tooltip>
            </div>
            <div className="mt-2.5 flex items-baseline gap-1.5">
              {loading ? (
                <Skeleton className="h-9 w-24" />
              ) : (
                <>
                  <span className="font-display text-[32px] leading-none font-semibold tracking-tight tabular-nums">
                    {formatNumber(value)}
                  </span>
                  {unit && (
                    <span className="text-muted-foreground text-xs">{unit}</span>
                  )}
                </>
              )}
            </div>
            <div className="text-muted-foreground mt-3 flex items-center gap-1.5 text-[11px]">
              {footnote}
            </div>
          </div>
          <div
            className={cn(
              "flex size-11 shrink-0 items-center justify-center rounded-2xl ring-1 transition-transform duration-300 group-hover:scale-105",
              accent
            )}
          >
            <Icon className="size-5" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/*                                加载骨架屏                                  */
/* -------------------------------------------------------------------------- */

function DashboardSkeleton() {
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Card key={i} className="gap-0 py-5">
            <CardContent className="space-y-3 px-5">
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-9 w-28" />
              <Skeleton className="h-3 w-32" />
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="gap-0 py-0 lg:col-span-8">
          <CardHeader className="px-5 py-4">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-3 w-44" />
          </CardHeader>
          <CardContent className="px-5 pb-5">
            <Skeleton className="h-[268px] w-full rounded-xl" />
          </CardContent>
        </Card>
        <Card className="gap-0 py-0 lg:col-span-4">
          <CardHeader className="px-5 py-4">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-3 w-40" />
          </CardHeader>
          <CardContent className="space-y-3 px-5 pb-5">
            <div className="grid grid-cols-3 gap-2">
              <Skeleton className="h-14 rounded-lg" />
              <Skeleton className="h-14 rounded-lg" />
              <Skeleton className="h-14 rounded-lg" />
            </div>
            <Skeleton className="h-[190px] w-full rounded-xl" />
          </CardContent>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="gap-0 py-0 lg:col-span-8">
          <CardHeader className="px-5 py-4">
            <Skeleton className="h-4 w-24" />
          </CardHeader>
          <CardContent className="space-y-3 px-5 pb-5">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-lg" />
            ))}
          </CardContent>
        </Card>
        <Card className="gap-0 py-0 lg:col-span-4">
          <CardHeader className="px-5 py-4">
            <Skeleton className="h-4 w-24" />
          </CardHeader>
          <CardContent className="space-y-3 px-5 pb-5">
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-24 w-full" />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                 主页面                                     */
/* -------------------------------------------------------------------------- */

export default function DashboardPage() {
  const [data, setData] = React.useState<OverviewData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = React.useState<Date | null>(null);
  const hasDataRef = React.useRef(false);

  const load = React.useCallback(async (silent = false, manual = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await api.getOverview();
      hasDataRef.current = true;
      setData(res);
      setError(null);
      setLastUpdated(new Date());
      if (manual) toast.success("总览数据已刷新");
    } catch (err) {
      const message = getErrorMessage(err, "加载总览数据失败");
      if (!hasDataRef.current) {
        setError(message);
      } else if (manual) {
        toast.error(message);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    void load(false);
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true);
    }, 30_000);
    const onVisible = () => {
      if (!document.hidden) void load(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const stats: OverviewStats = data?.stats ?? {
    onlinePlayers: 0,
    totalAccounts: 0,
    totalRoles: 0,
    totalPlayers: 0,
    totalGuilds: 0,
    chatMessages: 0,
    onlineChatSessions: 0,
  };

  const trendData = React.useMemo<TrendPoint[]>(() => {
    if (!data) return [];
    if (data.trend.length > 0) return data.trend;
    return buildFallbackTrend(data.stats.onlinePlayers, data.trendWindowMinutes || 60);
  }, [data]);

  const syntheticTrend = !!data && data.trend.length === 0;
  const hasRequests = React.useMemo(
    () => trendData.some((p) => p.requests > 0),
    [trendData]
  );

  const realmBars = React.useMemo(() => {
    if (!data) return [];
    if (data.distribution.realms.length > 0) {
      return [...data.distribution.realms]
        .filter((r) => r.count > 0)
        .sort((a, b) => b.count - a.count)
        .slice(0, 8)
        .map((r) => ({ name: r.name || `境界 ${r.realm}`, count: r.count }));
    }
    return [...data.distribution.vipLevels]
      .filter((v) => v.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, 8)
      .map((v) => ({ name: v.level === 0 ? "VIP 0" : `VIP ${v.level}`, count: v.count }));
  }, [data]);

  const protocolBars = React.useMemo(() => {
    if (!data) return [];
    return [...data.requestStats.topMessages]
      .sort((a, b) => b.count - a.count)
      .slice(0, 7);
  }, [data]);

  const onlinePlayers = data?.onlinePlayers ?? [];
  const server = data?.server;
  const memory = server?.memory;
  const reqStats = data?.requestStats;

  const heapPercent = React.useMemo(() => {
    if (!memory || memory.heapTotal <= 0) return 0;
    return Math.min(100, Math.round((memory.heapUsed / memory.heapTotal) * 100));
  }, [memory]);

  const quickLinks = NAV_ITEMS.filter((item) => !item.end);
  const quickAccents = [
    "bg-primary/10 text-primary ring-primary/20",
    "bg-amber-500/12 text-amber-700 ring-amber-500/20 dark:text-amber-300",
    "bg-violet-500/12 text-violet-600 ring-violet-500/20 dark:text-violet-400",
    "bg-sky-500/12 text-sky-600 ring-sky-500/20 dark:text-sky-400",
    "bg-rose-500/12 text-rose-600 ring-rose-500/20 dark:text-rose-400",
  ];

  const todayText = React.useMemo(
    () =>
      new Date().toLocaleDateString("zh-CN", {
        year: "numeric",
        month: "long",
        day: "numeric",
        weekday: "long",
      }),
    []
  );

  return (
    <div className="space-y-5 lg:space-y-6">
      {/* 页头 */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="text-primary flex items-center gap-1.5 text-[11px] font-medium tracking-[0.22em] uppercase">
            <Sparkles className="size-3.5" />
            Overview
          </div>
          <h1 className="font-display mt-1.5 text-2xl font-semibold tracking-wide sm:text-[28px]">
            总览仪表盘
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            实时掌握造化仙府服务器运行态势、玩家活跃与核心运营指标
            <span className="text-muted-foreground/60 ml-2 hidden text-xs md:inline">
              · {todayText}
            </span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          {lastUpdated && (
            <span className="text-muted-foreground hidden items-center gap-1.5 text-[11px] sm:inline-flex">
              <span className="relative flex size-1.5">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60" />
                <span className="relative inline-flex size-1.5 rounded-full bg-emerald-500" />
              </span>
              更新于 {lastUpdated.toLocaleTimeString("zh-CN", { hour12: false })}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs shadow-xs"
            onClick={() => void load(true, true)}
            disabled={loading || refreshing}
          >
            <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
            {refreshing ? "刷新中…" : "刷新数据"}
          </Button>
        </div>
      </div>

      {/* 首次加载骨架 */}
      {loading && !data ? (
        <DashboardSkeleton />
      ) : error && !data ? (
        <Card className="border-destructive/30">
          <CardContent className="flex flex-col items-center justify-center gap-4 py-14 text-center">
            <div className="bg-destructive/10 text-destructive flex size-14 items-center justify-center rounded-2xl">
              <CircleAlert className="size-7" />
            </div>
            <div>
              <div className="text-base font-semibold">总览数据加载失败</div>
              <p className="text-muted-foreground mt-1 max-w-md text-sm">{error}</p>
            </div>
            <Button onClick={() => void load(false)} className="gap-1.5">
              <RefreshCw className="size-4" />
              重新加载
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* 4 个 KPI 卡片 */}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              label="在线玩家"
              value={stats.onlinePlayers}
              unit="人"
              hint="当前通过 WebSocket 在线的玩家会话数"
              icon={Radio}
              accent="bg-primary/12 text-primary ring-primary/25"
              delay={0}
              loading={loading && !data}
              footnote={
                <>
                  <Badge
                    variant="success"
                    className="h-5 rounded-full px-1.5 py-0 text-[10px] font-medium"
                  >
                    实时
                  </Badge>
                  <span>
                    在线会话 {formatNumber(stats.onlineChatSessions || stats.onlinePlayers)}
                  </span>
                </>
              }
            />
            <KpiCard
              label="总账号数"
              value={stats.totalAccounts}
              unit="个"
              hint="accounts.json 中已注册的账号总数"
              icon={UserRoundCheck}
              accent="bg-sky-500/12 text-sky-600 ring-sky-500/25 dark:text-sky-400"
              delay={60}
              loading={loading && !data}
              footnote={
                <>
                  <TrendingUp className="size-3.5 text-sky-600 dark:text-sky-400" />
                  <span>已注册账号总数</span>
                </>
              }
            />
            <KpiCard
              label="角色存档数"
              value={stats.totalRoles}
              unit="份"
              hint="服务器存档目录中的角色存档文件总数"
              icon={Users}
              accent="bg-amber-500/14 text-amber-700 ring-amber-500/25 dark:text-amber-300"
              delay={120}
              loading={loading && !data}
              footnote={
                <>
                  <Activity className="size-3.5 text-amber-600 dark:text-amber-400" />
                  <span>已创建角色存档</span>
                </>
              }
            />
            <KpiCard
              label="仙盟总数"
              value={stats.totalGuilds}
              unit="个"
              hint="guilds.json 中已建立的仙盟数量"
              icon={Server}
              accent="bg-violet-500/12 text-violet-600 ring-violet-500/25 dark:text-violet-400"
              delay={180}
              loading={loading && !data}
              footnote={
                <>
                  <Sparkles className="size-3.5 text-violet-600 dark:text-violet-400" />
                  <span>已建立仙盟</span>
                </>
              }
            />
          </div>

          {/* 趋势图 + 分布/协议图 */}
          <div className="grid gap-4 lg:grid-cols-12">
            {/* 活跃趋势 */}
            <Card className="animate-fade-in-up gap-0 py-0 shadow-[var(--shadow-card)] lg:col-span-8">
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 border-b px-5 py-4 [.border-b]:pb-4">
                <div>
                  <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                    <Activity className="text-primary size-4" />
                    近时段活跃趋势
                  </CardTitle>
                  <CardDescription className="mt-1 text-xs">
                    {syntheticTrend
                      ? "服务端暂未返回历史采样，当前展示在线基线"
                      : `过去 ${data?.trendWindowMinutes ?? 60} 分钟 · 每 ${data?.trendIntervalMinutes ?? 5} 分钟采样（共 ${trendData.length} 个点）`}
                  </CardDescription>
                </div>
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="text-muted-foreground flex items-center gap-1.5">
                    <span className="bg-chart-1 size-2 rounded-full" />
                    活跃玩家
                  </span>
                  {hasRequests && (
                    <span className="text-muted-foreground flex items-center gap-1.5">
                      <span className="bg-chart-2 size-2 rounded-full" />
                      请求数
                    </span>
                  )}
                </div>
              </CardHeader>
              <CardContent className="px-3 pt-4 pb-4 sm:px-5">
                <div className="h-[268px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={trendData}
                      margin={{ top: 8, right: 8, left: -14, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient id="zhTrendOnline" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.34} />
                          <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.02} />
                        </linearGradient>
                        <linearGradient id="zhTrendRequests" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.26} />
                          <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke="var(--border)"
                      />
                      <XAxis
                        dataKey="label"
                        tickLine={false}
                        axisLine={false}
                        minTickGap={28}
                        tickMargin={8}
                        tick={{ fontSize: 11 }}
                      />
                      <YAxis
                        yAxisId="left"
                        allowDecimals={false}
                        tickLine={false}
                        axisLine={false}
                        width={40}
                        tick={{ fontSize: 11 }}
                      />
                      <YAxis
                        yAxisId="right"
                        orientation="right"
                        allowDecimals={false}
                        tickLine={false}
                        axisLine={false}
                        width={44}
                        tick={{ fontSize: 11 }}
                        hide={!hasRequests}
                      />
                      <RechartsTooltip
                        content={ChartTooltip}
                        cursor={{ stroke: "var(--border)", strokeDasharray: "4 4" }}
                      />
                      <Area
                        yAxisId="left"
                        type="monotone"
                        dataKey="online"
                        name="活跃玩家"
                        stroke="var(--chart-1)"
                        strokeWidth={2.2}
                        fill="url(#zhTrendOnline)"
                        dot={false}
                        activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                      />
                      {hasRequests && (
                        <Area
                          yAxisId="right"
                          type="monotone"
                          dataKey="requests"
                          name="请求数"
                          stroke="var(--chart-2)"
                          strokeWidth={1.8}
                          strokeDasharray="4 3"
                          fill="url(#zhTrendRequests)"
                          dot={false}
                          activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                        />
                      )}
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>

            {/* 请求概况 + 分布/协议 */}
            <Card className="animate-fade-in-up gap-0 py-0 shadow-[var(--shadow-card)] [animation-delay:80ms] lg:col-span-4">
              <CardHeader className="flex flex-row items-start justify-between gap-2 border-b px-5 py-4 [.border-b]:pb-4">
                <div>
                  <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                    <BarChart3 className="text-primary size-4" />
                    分布与协议流量
                  </CardTitle>
                  <CardDescription className="mt-1 text-xs">
                    角色境界分布与高频协议 Top 榜
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent className="space-y-4 px-5 py-4">
                <div className="grid grid-cols-3 gap-2">
                  <div className="bg-muted/50 rounded-lg border px-2.5 py-2">
                    <div className="text-muted-foreground text-[10px]">总请求数</div>
                    <div className="mt-1 text-sm font-semibold tabular-nums">
                      {formatNumber(reqStats?.totalRequests ?? 0)}
                    </div>
                  </div>
                  <div className="bg-muted/50 rounded-lg border px-2.5 py-2">
                    <div className="text-muted-foreground text-[10px]">上行 c2s</div>
                    <div className="text-primary mt-1 text-sm font-semibold tabular-nums">
                      {formatNumber(reqStats?.c2s ?? 0)}
                    </div>
                  </div>
                  <div className="bg-muted/50 rounded-lg border px-2.5 py-2">
                    <div className="text-muted-foreground text-[10px]">下行 s2c</div>
                    <div className="mt-1 text-sm font-semibold text-amber-600 tabular-nums dark:text-amber-400">
                      {formatNumber(reqStats?.s2c ?? 0)}
                    </div>
                  </div>
                </div>

                <Tabs defaultValue="realms" className="gap-0">
                  <TabsList className="h-8 rounded-lg p-0.5">
                    <TabsTrigger value="realms" className="h-7 px-3 text-xs">
                      境界分布
                    </TabsTrigger>
                    <TabsTrigger value="protocols" className="h-7 px-3 text-xs">
                      高频协议
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="realms" className="mt-3">
                    {realmBars.length > 0 ? (
                      <div className="h-[212px] w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            data={realmBars}
                            layout="vertical"
                            margin={{ top: 4, right: 20, left: 4, bottom: 0 }}
                          >
                            <CartesianGrid
                              strokeDasharray="3 3"
                              horizontal={false}
                              stroke="var(--border)"
                            />
                            <XAxis
                              type="number"
                              allowDecimals={false}
                              tickLine={false}
                              axisLine={false}
                              tick={{ fontSize: 11 }}
                            />
                            <YAxis
                              type="category"
                              dataKey="name"
                              width={88}
                              tickLine={false}
                              axisLine={false}
                              tick={{ fontSize: 10 }}
                            />
                            <RechartsTooltip
                              content={ChartTooltip}
                              cursor={{ fill: "var(--accent)", opacity: 0.5 }}
                            />
                            <Bar
                              dataKey="count"
                              name="角色数"
                              radius={[0, 6, 6, 0]}
                              barSize={14}
                            >
                              {realmBars.map((_, idx) => (
                                <Cell
                                  key={idx}
                                  fill="var(--chart-1)"
                                  fillOpacity={Math.max(0.42, 0.95 - idx * 0.07)}
                                />
                              ))}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <ChartEmpty
                        icon={Users}
                        title="暂无角色分布数据"
                        description="当服务器生成角色存档后，此处将展示各境界玩家数量分布"
                      />
                    )}
                  </TabsContent>

                  <TabsContent value="protocols" className="mt-3">
                    {protocolBars.length > 0 ? (
                      <div className="h-[212px] w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            data={protocolBars}
                            layout="vertical"
                            margin={{ top: 4, right: 18, left: 4, bottom: 0 }}
                          >
                            <CartesianGrid
                              strokeDasharray="3 3"
                              horizontal={false}
                              stroke="var(--border)"
                            />
                            <XAxis
                              type="number"
                              allowDecimals={false}
                              tickLine={false}
                              axisLine={false}
                              tick={{ fontSize: 11 }}
                            />
                            <YAxis
                              type="category"
                              dataKey="name"
                              width={112}
                              tickLine={false}
                              axisLine={false}
                              tick={{ fontSize: 10 }}
                            />
                            <RechartsTooltip
                              content={ChartTooltip}
                              cursor={{ fill: "var(--accent)", opacity: 0.5 }}
                            />
                            <Bar
                              dataKey="count"
                              name="请求数"
                              radius={[0, 6, 6, 0]}
                              barSize={14}
                            >
                              {protocolBars.map((_, idx) => (
                                <Cell
                                  key={idx}
                                  fill={idx === 0 ? "var(--chart-2)" : "var(--chart-1)"}
                                  fillOpacity={idx === 0 ? 0.95 : 0.8 - idx * 0.07}
                                />
                              ))}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <ChartEmpty
                        icon={BarChart3}
                        title="暂无协议统计"
                        description="当玩家产生请求后，此处将展示高频协议调用 Top 榜"
                      />
                    )}
                  </TabsContent>
                </Tabs>
              </CardContent>
            </Card>
          </div>

          {/* 在线玩家 + 服务运行指标 */}
          <div className="grid gap-4 lg:grid-cols-12">
            {/* 在线玩家列表 */}
            <Card className="animate-fade-in-up gap-0 py-0 shadow-[var(--shadow-card)] lg:col-span-8">
              <CardHeader className="flex flex-row items-center justify-between gap-2 border-b px-5 py-4 [.border-b]:pb-4">
                <div>
                  <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                    <Radio className="text-primary size-4" />
                    在线玩家
                    <Badge
                      variant="success"
                      className="rounded-full px-2 py-0 text-[11px] font-medium tabular-nums"
                    >
                      {onlinePlayers.length} 人在线
                    </Badge>
                  </CardTitle>
                  <CardDescription className="mt-1 text-xs">
                    当前在线会话与角色实时概览
                  </CardDescription>
                </div>
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1 text-xs shadow-xs"
                >
                  <Link to="/players">
                    角色管理
                    <ArrowUpRight className="size-3.5" />
                  </Link>
                </Button>
              </CardHeader>
              <CardContent className="px-0">
                {onlinePlayers.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
                    <div className="bg-muted text-muted-foreground flex size-14 items-center justify-center rounded-2xl">
                      <Inbox className="size-7" />
                    </div>
                    <div>
                      <div className="text-sm font-medium">当前暂无在线玩家</div>
                      <p className="text-muted-foreground mt-1 text-xs">
                        当道友登录游戏后，将实时显示在此列表中
                      </p>
                    </div>
                  </div>
                ) : (
                  <ScrollArea className="max-h-[336px]">
                    <ul className="divide-y">
                      {onlinePlayers.map((p, idx) => (
                        <li
                          key={`${p.roleId}-${idx}`}
                          className="hover:bg-muted/40 flex items-center gap-3 px-5 py-3 transition-colors"
                        >
                          <Avatar className="ring-primary/20 size-9 ring-1">
                            <AvatarFallback
                              className={cn(
                                "text-xs font-semibold",
                                AVATAR_TONES[idx % AVATAR_TONES.length]
                              )}
                            >
                              {(p.name || "道").slice(0, 1)}
                            </AvatarFallback>
                          </Avatar>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-medium">
                                {p.name}
                              </span>
                              {p.vipLevel > 0 && (
                                <Badge
                                  variant="gold"
                                  className="h-4.5 px-1.5 py-0 text-[10px] font-semibold"
                                >
                                  VIP {p.vipLevel}
                                </Badge>
                              )}
                              <span className="relative flex size-1.5 shrink-0">
                                <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60" />
                                <span className="relative inline-flex size-1.5 rounded-full bg-emerald-500" />
                              </span>
                            </div>
                            <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-[11px]">
                              <span className="font-mono-code">ID {p.roleId}</span>
                              {p.username && (
                                <>
                                  <span className="opacity-40">·</span>
                                  <span className="truncate">账号 {p.username}</span>
                                </>
                              )}
                              {p.saveKey && (
                                <>
                                  <span className="hidden opacity-40 sm:inline">·</span>
                                  <span className="font-mono-code hidden sm:inline">
                                    {p.saveKey}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-4 text-right">
                            <div className="hidden sm:block">
                              <div className="text-[11px] font-medium">
                                {realmLabel(p)}
                              </div>
                              <div className="text-muted-foreground mt-0.5 text-[10px]">
                                Lv.{p.level}
                              </div>
                            </div>
                            <div className="min-w-[72px]">
                              <div className="flex items-center justify-end gap-1 text-xs font-medium tabular-nums">
                                <Swords className="text-muted-foreground size-3" />
                                {formatCompactNumber(p.combatPower)}
                              </div>
                              <div className="text-muted-foreground mt-0.5 text-[10px]">
                                战力
                              </div>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </ScrollArea>
                )}
              </CardContent>
            </Card>

            {/* 服务运行指标 */}
            <Card className="animate-fade-in-up gap-0 py-0 shadow-[var(--shadow-card)] [animation-delay:80ms] lg:col-span-4">
              <CardHeader className="border-b px-5 py-4 [.border-b]:pb-4">
                <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                  <Server className="text-primary size-4" />
                  服务运行指标
                </CardTitle>
                <CardDescription className="mt-1 text-xs">
                  Node.js 进程健康状态与运行统计
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 px-5 py-4">
                <div className="from-primary/10 ring-primary/15 rounded-xl bg-gradient-to-br to-transparent p-3.5 ring-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
                      <Clock3 className="size-3.5" />
                      持续运行时间
                    </span>
                    <Badge
                      variant={server && server.status === "offline" ? "destructive" : "success"}
                      className="gap-1 rounded-full px-2 py-0 text-[10px]"
                    >
                      <span className="size-1.5 rounded-full bg-current" />
                      {server && server.status === "offline" ? "服务离线" : "运行正常"}
                    </Badge>
                  </div>
                  <div className="font-display mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">
                    {formatDuration(server?.uptimeMs ?? 0)}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground flex items-center gap-1.5">
                      <MemoryStick className="size-3.5" />
                      堆内存使用
                    </span>
                    <span className="font-medium tabular-nums">
                      {formatBytes(memory?.heapUsed ?? 0)} /{" "}
                      {formatBytes(memory?.heapTotal ?? 0)}
                    </span>
                  </div>
                  <Progress
                    value={heapPercent}
                    indicatorClassName={
                      heapPercent >= 85
                        ? "bg-destructive"
                        : heapPercent >= 70
                          ? "bg-amber-500"
                          : "bg-primary"
                    }
                  />
                  <div className="text-muted-foreground flex items-center justify-between text-[10px]">
                    <span>堆内存占用率</span>
                    <span className="tabular-nums">{heapPercent}%</span>
                  </div>
                </div>

                <Separator />

                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                  <MetricItem
                    icon={MemoryStick}
                    label="常驻内存 RSS"
                    value={formatBytes(memory?.rss ?? 0)}
                  />
                  <MetricItem
                    icon={Cpu}
                    label="外部内存"
                    value={formatBytes(memory?.external ?? 0)}
                  />
                  <MetricItem
                    label="Node 版本"
                    value={server?.nodeVersion || "—"}
                  />
                  <MetricItem
                    label="进程 PID"
                    value={server?.pid ? String(server.pid) : "—"}
                  />
                  <MetricItem
                    label="服务端口"
                    value={server?.port ? String(server.port) : "—"}
                  />
                  <MetricItem
                    label="在线玩家"
                    value={`${formatNumber(stats.onlinePlayers)} 人`}
                  />
                  <MetricItem
                    label="聊天消息总数"
                    value={`${formatNumber(stats.chatMessages)} 条`}
                  />
                  <MetricItem
                    label="请求扫描行数"
                    value={formatNumber(reqStats?.scannedLines ?? 0)}
                  />
                </dl>
              </CardContent>
            </Card>
          </div>

          {/* 快捷入口 */}
          <section aria-label="快捷入口" className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-muted-foreground text-xs font-medium tracking-[0.16em] uppercase">
                快捷入口
              </h2>
              <span className="text-muted-foreground/70 text-[11px]">
                常用运营管理操作
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              {quickLinks.map((item, idx) => (
                <Link
                  key={item.path}
                  to={item.path}
                  className="bg-card group hover:border-primary/35 relative overflow-hidden rounded-xl border p-4 shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:shadow-md"
                >
                  <div className="flex items-center justify-between">
                    <div
                      className={cn(
                        "flex size-9 items-center justify-center rounded-lg ring-1 transition-transform duration-300 group-hover:scale-105",
                        quickAccents[idx % quickAccents.length]
                      )}
                    >
                      <item.icon className="size-4" />
                    </div>
                    <ArrowUpRight className="text-muted-foreground/50 group-hover:text-primary size-4 transition-all duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </div>
                  <div className="mt-3 text-sm font-medium">{item.title}</div>
                  <div className="text-muted-foreground mt-0.5 text-[11px] leading-relaxed">
                    {item.description}
                  </div>
                </Link>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function MetricItem({
  icon: Icon,
  label,
  value,
}: {
  icon?: LucideIcon;
  label: string;
  value: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground flex items-center gap-1 text-[11px]">
        {Icon && <Icon className="size-3.5" />}
        {label}
      </dt>
      <dd className="mt-0.5 truncate font-medium tabular-nums" title={value}>
        {value}
      </dd>
    </div>
  );
}

function ChartEmpty({
  icon: Icon,
  title,
  description,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
}) {
  return (
    <div className="border-border/80 flex h-[212px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 text-center">
      <div className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-xl">
        <Icon className="size-5" />
      </div>
      <div className="text-xs font-medium">{title}</div>
      <p className="text-muted-foreground max-w-[240px] text-[11px] leading-relaxed">
        {description}
      </p>
    </div>
  );
}
