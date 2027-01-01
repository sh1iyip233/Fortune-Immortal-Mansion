import * as React from "react";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { Loader2 } from "lucide-react";

import { AuthProvider, useAuth } from "@/lib/auth";
import { ThemeProvider } from "@/lib/theme";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import AdminLayout from "@/components/layout/AdminLayout";
import LoginPage from "@/pages/LoginPage";
import DashboardPage from "@/pages/DashboardPage";
import PlayersPage from "@/pages/PlayersPage";
import MailBroadcastPage from "@/pages/MailBroadcastPage";
import GuildsPage from "@/pages/GuildsPage";
import ChatLogsPage from "@/pages/ChatLogsPage";
import ConfigWorldPage from "@/pages/ConfigWorldPage";

function FullScreenLoader() {
  return (
    <div className="bg-background flex min-h-svh flex-col items-center justify-center gap-4">
      <div className="relative flex size-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#266b5f] via-[#164840] to-[#0b2825] shadow-[0_10px_30px_-12px_rgba(0,0,0,0.6)] ring-1 ring-gold/55">
        <span className="font-display bg-gradient-to-br from-[#f7e4a6] via-[#d9b25f] to-[#f2d98f] bg-clip-text text-xl font-bold text-transparent">
          仙
        </span>
      </div>
      <div className="text-muted-foreground flex items-center gap-2 text-sm">
        <Loader2 className="text-primary size-4 animate-spin" />
        正在验证管理员会话…
      </div>
    </div>
  );
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();

  if (status === "loading") return <FullScreenLoader />;
  if (status !== "authenticated") {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }
  return <>{children}</>;
}

function PublicOnly({ children }: { children: React.ReactNode }) {
  const { status } = useAuth();

  if (status === "loading") return <FullScreenLoader />;
  if (status === "authenticated") return <Navigate to="/" replace />;
  return <>{children}</>;
}

function AppRoutes() {
  return (
    <Routes>
      <Route
        path="/login"
        element={
          <PublicOnly>
            <LoginPage />
          </PublicOnly>
        }
      />

      <Route
        element={
          <RequireAuth>
            <AdminLayout />
          </RequireAuth>
        }
      >
        <Route index element={<DashboardPage />} />
        <Route path="players" element={<PlayersPage />} />
        <Route path="mail" element={<MailBroadcastPage />} />
        <Route path="guilds" element={<GuildsPage />} />
        <Route path="chat-logs" element={<ChatLogsPage />} />
        <Route path="config-world" element={<ConfigWorldPage />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

const rawBase = import.meta.env.BASE_URL || "/";
const routerBasename = rawBase === "/" ? "/" : rawBase.replace(/\/+$/, "");

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <TooltipProvider delayDuration={180}>
          <BrowserRouter basename={routerBasename}>
            <AppRoutes />
          </BrowserRouter>
          <Toaster />
        </TooltipProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
