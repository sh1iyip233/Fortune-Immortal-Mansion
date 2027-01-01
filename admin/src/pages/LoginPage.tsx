import * as React from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LockKeyhole,
  Mail,
  ShieldCheck,
  Sparkles,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";

import { useAuth } from "@/lib/auth";
import { getErrorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { BrandMark } from "@/components/layout/AppSidebar";
import { ThemeToggle } from "@/components/layout/ThemeToggle";

const FEATURES = [
  {
    icon: ShieldCheck,
    title: "账号与角色管控",
    description: "封禁解封、角色改档、资源发放全链路可追溯",
  },
  {
    icon: Mail,
    title: "邮件与全服公告",
    description: "精准触达指定道友，或向全服推送系统公告",
  },
  {
    icon: Activity,
    title: "实时运行监控",
    description: "在线趋势、仙盟动态、聊天监管与协议日志尽在掌握",
  },
];

const DEFAULT_ACCOUNT = { username: "admin", password: "admin123" };

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();

  const [username, setUsername] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const from = (
    location.state as { from?: { pathname?: string } } | null
  )?.from?.pathname;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const u = username.trim();
    if (!u || !password) {
      setError("请输入管理员账号和登录密码");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const me = await login(u, password);
      toast.success("登录成功", {
        description: `欢迎回来，${me.displayName || me.username}`,
      });
      navigate(from && from !== "/login" ? from : "/", { replace: true });
    } catch (err) {
      const message = getErrorMessage(err, "登录失败，请检查账号或密码");
      setError(message);
    } finally {
      setSubmitting(false);
    }
  };

  const fillDemoAccount = () => {
    setUsername(DEFAULT_ACCOUNT.username);
    setPassword(DEFAULT_ACCOUNT.password);
    setError(null);
  };

  return (
    <div className="bg-background relative flex min-h-svh w-full">
      {/* 左侧品牌区 */}
      <aside className="bg-sidebar text-sidebar-foreground relative hidden w-[46%] max-w-[660px] flex-col justify-between overflow-hidden p-10 lg:flex xl:p-14">
        {/* 背景光晕与纹理 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              "radial-gradient(720px 420px at 20% 0%, rgba(72, 190, 160, 0.22), transparent 65%), radial-gradient(620px 380px at 95% 95%, rgba(214, 176, 94, 0.16), transparent 65%), linear-gradient(160deg, #11312d 0%, #0c2421 48%, #081a19 100%)",
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.45]"
          style={{
            backgroundImage:
              "linear-gradient(to right, rgba(255,255,255,0.045) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.045) 1px, transparent 1px)",
            backgroundSize: "48px 48px",
            maskImage:
              "linear-gradient(to bottom, black, transparent 85%)",
          }}
        />
        <span
          aria-hidden="true"
          className="font-display pointer-events-none absolute -right-10 -bottom-28 text-[420px] leading-none font-bold text-white/[0.035] select-none"
        >
          仙
        </span>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1/3 -left-24 size-72 rounded-full bg-emerald-400/10 blur-3xl"
        />

        <div className="relative flex items-center gap-3">
          <BrandMark className="size-10" />
          <div className="leading-tight">
            <div className="font-display text-base font-semibold tracking-[0.18em]">
              造化仙府
            </div>
            <div className="mt-0.5 text-[10px] tracking-[0.26em] text-sidebar-foreground/45">
              ZAOHUA XIANFU · ADMIN
            </div>
          </div>
        </div>

        <div className="relative max-w-[440px]">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-gold/30 bg-gold/10 px-3 py-1 text-[11px] font-medium tracking-wider text-amber-200/90">
            <Sparkles className="size-3.5" />
            仙途运维 · 管理中枢
          </div>
          <h1 className="font-display mt-5 text-[40px] leading-[1.2] font-semibold tracking-wide text-white xl:text-[46px]">
            掌仙途之枢机
            <br />
            <span className="bg-gradient-to-r from-[#f7e4a6] via-[#e2bd6d] to-[#9fe0cc] bg-clip-text text-transparent">
              观万象于方寸
            </span>
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-sidebar-foreground/60">
            造化仙府管理后台为运营团队提供账号、角色、仙盟、邮件公告与实时日志的一体化管理能力，守护每一位道友的修仙之旅。
          </p>

          <ul className="mt-8 space-y-4">
            {FEATURES.map((item) => (
              <li key={item.title} className="flex items-start gap-3.5">
                <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] text-sidebar-primary ring-1 ring-white/10">
                  <item.icon className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-white/90">
                    {item.title}
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-sidebar-foreground/50">
                    {item.description}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="relative flex items-center justify-between text-[11px] text-sidebar-foreground/40">
          <span>© {new Date().getFullYear()} 造化仙府 · 仙途管理后台</span>
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="size-3.5 text-sidebar-primary/70" />
            安全会话认证
          </span>
        </div>
      </aside>

      {/* 右侧登录区 */}
      <section className="relative flex flex-1 flex-col">
        <div className="glow-jade-radial pointer-events-none absolute inset-0 -z-10 opacity-70" />
        <div
          aria-hidden="true"
          className="pattern-grid pointer-events-none absolute inset-0 -z-10 opacity-40 [mask-image:radial-gradient(ellipse_at_center,black,transparent_75%)]"
        />

        <div className="flex items-center justify-between px-5 pt-5 sm:px-8">
          <div className="flex items-center gap-2.5 lg:hidden">
            <BrandMark className="size-9" />
            <div className="leading-tight">
              <div className="font-display text-sm font-semibold tracking-[0.14em]">
                造化仙府
              </div>
              <div className="text-[10px] tracking-[0.18em] text-muted-foreground">
                仙途管理后台
              </div>
            </div>
          </div>
          <div className="ml-auto">
            <ThemeToggle />
          </div>
        </div>

        <div className="flex flex-1 items-center justify-center px-5 py-8 sm:px-8">
          <div className="animate-fade-in-up w-full max-w-[420px]">
            <Card className="border-border/70 gap-0 overflow-hidden py-0 shadow-[0_28px_70px_-32px_rgba(8,36,32,0.4)]">
              <div className="from-primary via-gold to-primary/30 h-1 w-full bg-gradient-to-r" />
              <div className="p-6 sm:p-8">
                <CardHeader className="gap-1.5 p-0">
                  <div className="text-primary bg-primary/8 border-primary/20 mb-2 inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium">
                    <ShieldCheck className="size-3.5" />
                    管理员身份认证
                  </div>
                  <CardTitle className="font-display text-2xl tracking-wide">
                    登录管理后台
                  </CardTitle>
                  <CardDescription>
                    使用管理员账号进入「造化仙府 · 仙途管理后台」
                  </CardDescription>
                </CardHeader>

                <form
                  onSubmit={handleSubmit}
                  className="mt-6 space-y-4"
                  noValidate
                >
                  {error && (
                    <Alert variant="destructive" className="animate-fade-in">
                      <CircleAlert />
                      <AlertTitle>登录失败</AlertTitle>
                      <AlertDescription>{error}</AlertDescription>
                    </Alert>
                  )}

                  <div className="space-y-2">
                    <Label htmlFor="login-username">管理员账号</Label>
                    <div className="relative">
                      <UserRound className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
                      <Input
                        id="login-username"
                        name="username"
                        autoComplete="username"
                        placeholder="请输入管理员账号"
                        className="h-10 pl-9"
                        value={username}
                        onChange={(e) => {
                          setUsername(e.target.value);
                          if (error) setError(null);
                        }}
                        disabled={submitting}
                        autoFocus
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="login-password">登录密码</Label>
                    <div className="relative">
                      <LockKeyhole className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
                      <Input
                        id="login-password"
                        name="password"
                        type={showPassword ? "text" : "password"}
                        autoComplete="current-password"
                        placeholder="请输入登录密码"
                        className="h-10 pr-10 pl-9"
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          if (error) setError(null);
                        }}
                        disabled={submitting}
                      />
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => setShowPassword((s) => !s)}
                        aria-label={showPassword ? "隐藏密码" : "显示密码"}
                        className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2.5 flex size-7 -translate-y-1/2 items-center justify-center rounded-md transition-colors"
                      >
                        {showPassword ? (
                          <EyeOff className="size-4" />
                        ) : (
                          <Eye className="size-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <Button
                    type="submit"
                    className={cn(
                      "h-10 w-full gap-2 text-sm font-medium shadow-[0_12px_26px_-14px_var(--primary)]",
                      submitting && "opacity-90"
                    )}
                    disabled={submitting}
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        正在验证身份…
                      </>
                    ) : (
                      <>
                        进入管理后台
                        <ArrowRight className="size-4" />
                      </>
                    )}
                  </Button>
                </form>

                <div className="bg-muted/50 border-border mt-6 rounded-lg border border-dashed p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-muted-foreground flex items-center gap-2 text-xs">
                      <KeyRound className="text-gold size-3.5 shrink-0" />
                      <span>
                        默认测试账号：{" "}
                        <code className="font-mono-code text-foreground">
                          admin
                        </code>{" "}
                        /{" "}
                        <code className="font-mono-code text-foreground">
                          admin123
                        </code>
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 shrink-0 px-2.5 text-[11px]"
                      onClick={fillDemoAccount}
                      disabled={submitting}
                    >
                      一键填入
                    </Button>
                  </div>
                </div>
              </div>
            </Card>

            <p className="text-muted-foreground mt-4 text-center text-[11px]">
              会话令牌仅存储于当前浏览器 · 请勿在公共设备保存登录状态
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
