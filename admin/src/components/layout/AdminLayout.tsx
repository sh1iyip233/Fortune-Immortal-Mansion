import * as React from "react";
import { Outlet, useLocation } from "react-router-dom";

import { cn } from "@/lib/utils";
import { AppSidebar, MobileSidebar } from "@/components/layout/AppSidebar";
import { Topbar } from "@/components/layout/Topbar";
import { ChangePasswordDialog } from "@/components/features/ChangePasswordDialog";

const COLLAPSE_KEY = "zh-admin-sidebar-collapsed";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

export default function AdminLayout() {
  const [collapsed, setCollapsed] = React.useState<boolean>(readCollapsed);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [passwordOpen, setPasswordOpen] = React.useState(false);
  const location = useLocation();

  const openChangePassword = React.useCallback(() => {
    setPasswordOpen(true);
  }, []);

  React.useEffect(() => {
    setMobileOpen(false);
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [location.pathname]);

  const handleToggleCollapse = React.useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  return (
    <div className="bg-background flex min-h-svh w-full">
      <AppSidebar
        collapsed={collapsed}
        onToggleCollapse={handleToggleCollapse}
        onChangePassword={openChangePassword}
      />
      <MobileSidebar
        open={mobileOpen}
        onOpenChange={setMobileOpen}
        onChangePassword={openChangePassword}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          collapsed={collapsed}
          onToggleCollapse={handleToggleCollapse}
          onOpenMobile={() => setMobileOpen(true)}
          onChangePassword={openChangePassword}
        />

        <main className="relative isolate flex-1 overflow-hidden">
          <div
            aria-hidden="true"
            className="glow-jade-radial pointer-events-none absolute inset-0 -z-10 opacity-80"
          />
          <div
            aria-hidden="true"
            className="pattern-grid pointer-events-none absolute inset-0 -z-10 opacity-50 [mask-image:linear-gradient(to_bottom,black,transparent_70%)]"
          />
          <div className="mx-auto w-full max-w-[1600px] px-4 py-5 md:px-6 lg:px-8 lg:py-7">
            <div key={location.pathname} className="animate-fade-in-up">
              <Outlet />
            </div>
          </div>
        </main>

        <footer
          className={cn(
            "text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-[11px] md:px-6 lg:px-8"
          )}
        >
          <span className="font-display tracking-wide">
            造化仙府 · 仙途管理后台
          </span>
          <span className="text-muted-foreground/70">
            shadcn/ui · Radix UI · Tailwind CSS · 仅限授权运营人员使用
          </span>
        </footer>
      </div>

      <ChangePasswordDialog
        open={passwordOpen}
        onOpenChange={setPasswordOpen}
      />
    </div>
  );
}
