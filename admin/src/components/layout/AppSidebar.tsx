import * as React from "react";
import { NavLink } from "react-router-dom";
import {
  KeyRound,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { NAV_ITEMS } from "@/components/layout/nav";

interface SidebarContentProps {
  collapsed: boolean;
  onNavigate?: () => void;
  /** 桌面端折叠开关（移动端抽屉中不显示） */
  onToggleCollapse?: () => void;
  /** 打开修改管理员密码弹窗 */
  onChangePassword?: () => void;
}

export function BrandMark({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "relative flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#266b5f] via-[#164840] to-[#0b2825] shadow-[0_6px_18px_-6px_rgba(0,0,0,0.65)] ring-1 ring-gold/55",
        className
      )}
    >
      <span className="font-display bg-gradient-to-br from-[#f7e4a6] via-[#d9b25f] to-[#f2d98f] bg-clip-text text-[17px] font-bold leading-none text-transparent">
        仙
      </span>
      <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-gold shadow-[0_0_8px_var(--gold)]" />
    </div>
  );
}

function SidebarFooterStatus({ collapsed }: { collapsed: boolean }) {
  if (collapsed) {
    return (
      <div className="flex justify-center py-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="relative flex size-2.5">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-50" />
              <span className="relative inline-flex size-2.5 rounded-full bg-emerald-400" />
            </span>
          </TooltipTrigger>
          <TooltipContent side="right">服务器运行状态监测中</TooltipContent>
        </Tooltip>
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-sidebar-border bg-sidebar-accent/45 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="relative flex size-2">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-50" />
          <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
        </span>
        <span className="text-xs font-medium text-sidebar-foreground/90">
          仙府运维中枢
        </span>
        <Sparkles className="ml-auto size-3.5 text-gold/80" />
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-sidebar-foreground/50">
        实时同步账号、角色、仙盟与日志数据
      </p>
    </div>
  );
}

export function SidebarContent({
  collapsed,
  onNavigate,
  onToggleCollapse,
  onChangePassword,
}: SidebarContentProps) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 品牌区 */}
      <div
        className={cn(
          "flex h-14 shrink-0 items-center gap-2.5 border-b border-sidebar-border px-3",
          collapsed && "justify-center px-2"
        )}
      >
        <BrandMark />
        {!collapsed && (
          <div className="min-w-0 flex-1 leading-tight">
            <div className="font-display truncate text-[15px] font-semibold tracking-[0.12em] text-sidebar-foreground">
              造化仙府
            </div>
            <div className="mt-0.5 truncate text-[10px] tracking-[0.22em] text-sidebar-foreground/45">
              仙途管理后台
            </div>
          </div>
        )}
      </div>

      {/* 导航区 */}
      <nav
        aria-label="主导航"
        className={cn(
          "scrollbar-thin flex-1 overflow-y-auto py-4",
          collapsed ? "px-2" : "px-3"
        )}
      >
        {!collapsed && (
          <div className="mb-2 px-3 text-[10px] font-medium tracking-[0.18em] text-sidebar-foreground/40">
            运营管理
          </div>
        )}
        <ul className="flex flex-col gap-1">
          {NAV_ITEMS.map((item) => {
            const link = (
              <NavLink
                key={item.path}
                to={item.path}
                end={item.end}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    "group relative flex h-10 items-center gap-3 rounded-lg px-3 text-[13px] font-medium outline-none transition-all focus-visible:ring-2 focus-visible:ring-sidebar-ring/70",
                    collapsed && "justify-center px-0",
                    isActive
                      ? "bg-gradient-to-r from-sidebar-primary/22 via-sidebar-accent to-sidebar-accent/40 text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]"
                      : "text-sidebar-foreground/65 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && (
                      <span className="absolute top-1/2 left-0 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-sidebar-primary shadow-[0_0_10px_var(--sidebar-primary)]" />
                    )}
                    <item.icon
                      className={cn(
                        "size-[18px] shrink-0 transition-colors",
                        isActive
                          ? "text-sidebar-primary"
                          : "text-sidebar-foreground/55 group-hover:text-sidebar-foreground"
                      )}
                    />
                    {!collapsed && (
                      <span className="truncate">{item.title}</span>
                    )}
                    {!collapsed && isActive && (
                      <span className="ml-auto size-1.5 rounded-full bg-sidebar-primary/90" />
                    )}
                  </>
                )}
              </NavLink>
            );

            if (!collapsed) return link;
            return (
              <li key={item.path}>
                <Tooltip>
                  <TooltipTrigger asChild>{link}</TooltipTrigger>
                  <TooltipContent side="right" className="font-medium">
                    {item.title}
                  </TooltipContent>
                </Tooltip>
              </li>
            );
          })}
        </ul>

        {!collapsed && (
          <div className="mt-6 rounded-lg border border-sidebar-border/80 bg-sidebar-accent/25 px-3 py-3">
            <div className="flex items-center gap-2 text-[11px] font-medium text-sidebar-foreground/75">
              <ShieldCheck className="size-3.5 text-sidebar-primary" />
              安全提示
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-sidebar-foreground/45">
              高危操作（封禁、解散仙盟、发放资源）均会写入服务端日志，请谨慎执行。
            </p>
          </div>
        )}
      </nav>

      {/* 底部区 */}
      <div
        className={cn(
          "shrink-0 space-y-3 border-t border-sidebar-border p-3",
          collapsed && "flex flex-col items-center px-2"
        )}
      >
        <SidebarFooterStatus collapsed={collapsed} />
        {onChangePassword &&
          (collapsed ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={onChangePassword}
                  className="size-8 text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground"
                  aria-label="修改密码"
                >
                  <KeyRound className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">修改密码</TooltipContent>
            </Tooltip>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onChangePassword}
              className="w-full justify-start text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground"
            >
              <KeyRound className="size-4" />
              <span className="text-xs">修改密码</span>
            </Button>
          ))}
        {onToggleCollapse && (
          <Button
            type="button"
            variant="ghost"
            size={collapsed ? "icon" : "sm"}
            onClick={onToggleCollapse}
            className={cn(
              "w-full text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground",
              collapsed && "size-8"
            )}
            title={collapsed ? "展开侧边栏" : "收起侧边栏"}
          >
            {collapsed ? (
              <PanelLeftOpen className="size-4" />
            ) : (
              <>
                <PanelLeftClose className="size-4" />
                <span className="text-xs">收起侧边栏</span>
              </>
            )}
          </Button>
        )}
      </div>
    </div>
  );
}

interface AppSidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  onChangePassword?: () => void;
}

export function AppSidebar({
  collapsed,
  onToggleCollapse,
  onChangePassword,
}: AppSidebarProps) {
  return (
    <aside
      data-collapsed={collapsed}
      className={cn(
        "bg-sidebar sidebar-aura text-sidebar-foreground sticky top-0 hidden h-svh shrink-0 border-r border-sidebar-border transition-[width] duration-300 ease-out lg:block",
        collapsed ? "w-[68px]" : "w-[248px]"
      )}
    >
      <SidebarContent
        collapsed={collapsed}
        onToggleCollapse={onToggleCollapse}
        onChangePassword={onChangePassword}
      />
    </aside>
  );
}

interface MobileSidebarProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChangePassword?: () => void;
}

export function MobileSidebar({
  open,
  onOpenChange,
  onChangePassword,
}: MobileSidebarProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="left"
        className="bg-sidebar sidebar-aura text-sidebar-foreground w-[272px] gap-0 border-r border-sidebar-border p-0 sm:max-w-[280px] [&>button]:text-sidebar-foreground/70 [&>button]:hover:bg-sidebar-accent [&>button]:hover:text-sidebar-foreground"
      >
        <SheetTitle className="sr-only">导航菜单</SheetTitle>
        <SheetDescription className="sr-only">
          造化仙府 · 仙途管理后台导航菜单
        </SheetDescription>
        <SidebarContent
          collapsed={false}
          onNavigate={() => onOpenChange(false)}
          onChangePassword={
            onChangePassword
              ? () => {
                  onOpenChange(false);
                  window.setTimeout(onChangePassword, 180);
                }
              : undefined
          }
        />
      </SheetContent>
    </Sheet>
  );
}
