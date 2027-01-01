import * as React from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  ChevronDown,
  Gauge,
  KeyRound,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";

import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, formatDuration } from "@/lib/utils";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { getNavItemByPath } from "@/components/layout/nav";

interface ServerStatus {
  online: boolean | null;
  onlinePlayers: number | null;
  uptimeMs: number | null;
  checkedAt: number | null;
}

function useServerStatus(pathname: string): ServerStatus {
  const [status, setStatus] = React.useState<ServerStatus>({
    online: null,
    onlinePlayers: null,
    uptimeMs: null,
    checkedAt: null,
  });

  React.useEffect(() => {
    let alive = true;

    const check = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const overview = await api.getOverview();
        if (!alive) return;
        setStatus({
          online: overview.server.status !== "offline",
          onlinePlayers: overview.stats.onlinePlayers,
          uptimeMs: overview.server.uptimeMs,
          checkedAt: Date.now(),
        });
      } catch {
        if (!alive) return;
        setStatus({
          online: false,
          onlinePlayers: null,
          uptimeMs: null,
          checkedAt: Date.now(),
        });
      }
    };

    void check();
    const timer = window.setInterval(check, 30_000);
    const onVisible = () => {
      if (!document.hidden) void check();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pathname]);

  return status;
}

function ServerStatusBadge({ pathname }: { pathname: string }) {
  const status = useServerStatus(pathname);

  const online = status.online;
  const label =
    online === null ? "服务检测中" : online ? "服务在线" : "服务离线";
  const dotClass =
    online === null
      ? "bg-amber-500"
      : online
        ? "bg-emerald-500"
        : "bg-red-500";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          className={cn(
            "h-7 gap-1.5 rounded-full px-2.5 text-[11px] font-medium sm:text-xs",
            online === null &&
              "border-amber-500/30 bg-amber-500/8 text-amber-700 dark:text-amber-300",
            online === true &&
              "border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-300",
            online === false &&
              "border-red-500/30 bg-red-500/8 text-red-700 dark:text-red-300"
          )}
        >
          <span className="relative flex size-2">
            {online !== false && (
              <span
                className={cn(
                  "absolute inline-flex size-full animate-ping rounded-full opacity-60",
                  dotClass
                )}
              />
            )}
            <span
              className={cn("relative inline-flex size-2 rounded-full", dotClass)}
            />
          </span>
          <span className="hidden sm:inline">{label}</span>
        </Badge>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="text-xs">
        {online === false ? (
          <span>无法连接管理服务（/api/admin）</span>
        ) : online === true ? (
          <span>
            管理服务运行正常
            {status.onlinePlayers !== null
              ? ` · 在线 ${status.onlinePlayers} 人`
              : ""}
            {status.uptimeMs !== null
              ? ` · 已运行 ${formatDuration(status.uptimeMs)}`
              : ""}
          </span>
        ) : (
          <span>正在检测管理服务状态…</span>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

interface TopbarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  onOpenMobile: () => void;
  onChangePassword: () => void;
}

export function Topbar({
  collapsed,
  onToggleCollapse,
  onOpenMobile,
  onChangePassword,
}: TopbarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout, refreshMe } = useAuth();
  const current = getNavItemByPath(location.pathname);
  const displayName = user?.displayName || user?.username || "管理员";
  const initial = displayName.slice(0, 1).toUpperCase();

  const handleLogout = async () => {
    await logout();
    toast.success("已安全退出登录");
    navigate("/login", { replace: true });
  };

  const handleRefreshMe = async () => {
    await refreshMe();
    toast.success("管理员信息已刷新");
  };

  return (
    <header className="bg-background/80 supports-[backdrop-filter]:bg-background/65 sticky top-0 z-30 flex h-14 items-center gap-1.5 border-b px-3 backdrop-blur-xl md:gap-2 md:px-4 lg:px-6">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8 rounded-lg lg:hidden"
        onClick={onOpenMobile}
        aria-label="打开导航菜单"
      >
        <Menu className="size-[18px]" />
      </Button>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="hidden size-8 rounded-lg lg:inline-flex"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
          >
            {collapsed ? (
              <PanelLeftOpen className="size-[18px]" />
            ) : (
              <PanelLeftClose className="size-[18px]" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {collapsed ? "展开侧边栏" : "收起侧边栏"}
        </TooltipContent>
      </Tooltip>

      <Separator orientation="vertical" className="mx-1 hidden h-5 lg:block" />

      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Breadcrumb className="min-w-0">
          <BreadcrumbList className="flex-nowrap gap-1.5 text-[13px] sm:gap-2">
            <BreadcrumbItem className="hidden shrink-0 sm:inline-flex">
              <BreadcrumbLink asChild>
                <Link to="/" className="font-display tracking-wide">
                  仙途管理后台
                </Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="hidden sm:block" />
            <BreadcrumbItem className="min-w-0">
              <BreadcrumbPage className="flex items-center gap-1.5 truncate">
                {current && (
                  <current.icon className="text-primary size-3.5 shrink-0" />
                )}
                <span className="truncate">{current?.title ?? "总览仪表盘"}</span>
              </BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </div>

      <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
        <ServerStatusBadge pathname={location.pathname} />
        <ThemeToggle />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 rounded-lg"
              onClick={onChangePassword}
              aria-label="修改密码"
            >
              <KeyRound className="size-[18px]" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">修改密码</TooltipContent>
        </Tooltip>
        <Separator
          orientation="vertical"
          className="mx-0.5 hidden h-5 sm:block"
        />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              className="h-9 gap-2 rounded-full pr-2 pl-1 sm:pr-2.5"
              aria-label="管理员菜单"
            >
              <Avatar className="size-7 ring-1 ring-primary/30">
                <AvatarFallback className="bg-primary/12 text-primary text-xs font-semibold">
                  {initial}
                </AvatarFallback>
              </Avatar>
              <span className="hidden max-w-[100px] truncate text-xs font-medium sm:inline">
                {displayName}
              </span>
              <ChevronDown className="text-muted-foreground hidden size-3.5 sm:block" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel className="font-normal">
              <div className="flex items-center gap-2.5 py-1">
                <Avatar className="size-8 ring-1 ring-primary/25">
                  <AvatarFallback className="bg-primary/12 text-primary text-xs font-semibold">
                    {initial}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 leading-tight">
                  <div className="truncate text-sm font-semibold">
                    {displayName}
                  </div>
                  <div className="text-muted-foreground mt-0.5 flex items-center gap-1 truncate text-[11px]">
                    <ShieldCheck className="text-primary size-3" />
                    {user?.role || "管理员"} · {user?.username || "admin"}
                  </div>
                </div>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/">
                <Gauge />
                总览仪表盘
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/players">
                <UserRound />
                账号与角色管理
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => window.setTimeout(onChangePassword, 0)}
            >
              <KeyRound />
              修改密码
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void handleRefreshMe()}>
              <RefreshCw />
              刷新管理员信息
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => void handleLogout()}
            >
              <LogOut />
              退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
