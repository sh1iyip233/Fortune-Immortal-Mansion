import * as React from "react";
import {
  Check,
  CheckCircle2,
  CircleAlert,
  Copy,
  KeyRound,
  Loader2,
  LockKeyhole,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";

import { api, getErrorMessage } from "@/lib/api";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  evaluatePasswordStrength,
} from "@/lib/password";
import { cn, copyText } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import type { ResetPasswordResult } from "@/types/admin";

export interface ResetAccountTarget {
  username: string;
  userId?: number;
}

export interface ResetAccountPasswordDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  account: ResetAccountTarget | null;
  onReset?: (result: ResetPasswordResult) => void;
}

type ResetMode = "generated" | "custom";
type ResetFieldKey = "password" | "confirmPassword";
type ResetFieldErrors = Partial<Record<ResetFieldKey, string>>;

export function ResetAccountPasswordDialog({
  open,
  onOpenChange,
  account,
  onReset,
}: ResetAccountPasswordDialogProps) {
  const baseId = React.useId();
  const [mode, setMode] = React.useState<ResetMode>("generated");
  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<ResetFieldErrors>({});
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [result, setResult] = React.useState<ResetPasswordResult | null>(null);
  const [copied, setCopied] = React.useState(false);

  const passwordId = `${baseId}-reset-password`;
  const confirmId = `${baseId}-reset-confirm-password`;

  const strength = React.useMemo(
    () => (mode === "custom" ? evaluatePasswordStrength(password) : null),
    [mode, password]
  );

  const accountUsername = account?.username ?? "";

  React.useEffect(() => {
    setMode("generated");
    setPassword("");
    setConfirmPassword("");
    setFieldErrors({});
    setSubmitError(null);
    setSubmitting(false);
    setResult(null);
    setCopied(false);
  }, [open, accountUsername]);

  const clearError = (key: ResetFieldKey) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    if (submitError) setSubmitError(null);
  };

  const validateCustom = (): ResetFieldErrors => {
    const errors: ResetFieldErrors = {};
    if (!password) {
      errors.password = "请输入自定义新密码";
    } else if (
      password.length < PASSWORD_MIN_LENGTH ||
      password.length > PASSWORD_MAX_LENGTH
    ) {
      errors.password = `密码长度需为 ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} 位`;
    }
    if (!confirmPassword) {
      errors.confirmPassword = "请再次输入新密码";
    } else if (confirmPassword !== password) {
      errors.confirmPassword = "两次输入的新密码不一致";
    }
    return errors;
  };

  const handleSubmit = async () => {
    if (submitting || !accountUsername) return;

    let customPassword: string | undefined;
    if (mode === "custom") {
      const errors = validateCustom();
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
        setSubmitError(null);
        const firstKey: ResetFieldKey | undefined = (
          ["password", "confirmPassword"] as ResetFieldKey[]
        ).find((key) => errors[key]);
        if (firstKey === "password") document.getElementById(passwordId)?.focus();
        else if (firstKey) document.getElementById(confirmId)?.focus();
        return;
      }
      customPassword = password;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await api.resetAccountPassword(
        accountUsername,
        customPassword ? { password: customPassword } : {}
      );
      setResult(res);
      onReset?.(res);
      toast.success(`账号「${accountUsername}」密码已重置`, {
        description:
          res.generated === false
            ? "自定义新密码已生效，请安全告知玩家。"
            : "已生成随机新密码，请复制并安全告知玩家。",
      });
    } catch (err) {
      const message = getErrorMessage(err, "重置密码失败，请稍后重试");
      setSubmitError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async () => {
    if (!result?.password) return;
    const ok = await copyText(result.password);
    if (ok) {
      setCopied(true);
      toast.success("新密码已复制到剪贴板");
      window.setTimeout(() => setCopied(false), 1600);
    } else {
      toast.error("复制失败，请手动选择复制");
    }
  };

  const displayUsername = accountUsername || result?.username || "";
  const displayUserId = account?.userId ?? result?.userId;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md" aria-busy={submitting}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="bg-primary/10 text-primary flex size-8 items-center justify-center rounded-lg">
              <KeyRound className="size-4" />
            </span>
            重置账号密码
          </DialogTitle>
          <DialogDescription className="leading-relaxed">
            {result
              ? `账号「${displayUsername}」的登录密码已完成重置，旧密码与游戏会话已立即失效。`
              : `重置玩家账号「${displayUsername}」的登录密码。可选择由系统生成随机密码，或手动指定新密码。`}
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="space-y-3">
            <Alert variant="success">
              <CheckCircle2 />
              <AlertTitle>密码已重置成功</AlertTitle>
              <AlertDescription>
                请立即复制并安全地告知玩家；关闭窗口后不会再次展示明文密码。
              </AlertDescription>
            </Alert>

            {result.password ? (
              <div className="bg-muted/50 flex items-center justify-between gap-2 rounded-md border px-3 py-2.5">
                <code className="min-w-0 flex-1 truncate font-mono text-sm">
                  {result.password}
                </code>
                <Button size="sm" variant="outline" onClick={() => void handleCopy()}>
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  {copied ? "已复制" : "复制密码"}
                </Button>
              </div>
            ) : (
              <p className="text-muted-foreground rounded-md border border-dashed px-3 py-2.5 text-xs">
                {result.message || "服务端已完成密码重置。"}
              </p>
            )}

            <div className="text-muted-foreground space-y-0.5 text-xs">
              <p>
                账号：<span className="text-foreground font-medium">{displayUsername}</span>
                {result.generated !== undefined
                  ? result.generated
                    ? "（系统随机生成）"
                    : "（管理员自定义）"
                  : ""}
              </p>
              {displayUserId !== undefined ? (
                <p className="font-mono">UID {displayUserId}</p>
              ) : null}
              {result.message && result.password ? (
                <p className="text-muted-foreground/80">{result.message}</p>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-3.5">
            <div
              role="group"
              aria-label="新密码生成方式"
              className="bg-muted/50 grid grid-cols-2 gap-1 rounded-lg border p-1"
            >
              <button
                type="button"
                disabled={submitting}
                aria-pressed={mode === "generated"}
                onClick={() => {
                  setMode("generated");
                  setFieldErrors({});
                  setSubmitError(null);
                }}
                className={cn(
                  "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50",
                  mode === "generated"
                    ? "bg-background text-foreground shadow-xs ring-1 ring-border"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Sparkles className="size-3.5" />
                系统随机生成
              </button>
              <button
                type="button"
                disabled={submitting}
                aria-pressed={mode === "custom"}
                onClick={() => {
                  setMode("custom");
                  setFieldErrors({});
                  setSubmitError(null);
                }}
                className={cn(
                  "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50",
                  mode === "custom"
                    ? "bg-background text-foreground shadow-xs ring-1 ring-border"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <ShieldCheck className="size-3.5" />
                自定义新密码
              </button>
            </div>

            {mode === "generated" ? (
              <p className="text-muted-foreground rounded-md border border-dashed px-3 py-2.5 text-xs leading-relaxed">
                系统将生成高强度随机密码，提交成功后一次性展示；重置后该账号旧密码立即失效，所有游戏会话将被强制下线。
              </p>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor={passwordId}>新密码</Label>
                  <PasswordInput
                    id={passwordId}
                    name="resetPassword"
                    autoComplete="new-password"
                    placeholder={`请输入新密码（${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} 位）`}
                    leadingIcon={<LockKeyhole className="size-4" />}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      clearError("password");
                      clearError("confirmPassword");
                    }}
                    disabled={submitting}
                    maxLength={PASSWORD_MAX_LENGTH}
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby={
                      fieldErrors.password ? `${passwordId}-error` : undefined
                    }
                    autoFocus
                  />
                  {fieldErrors.password ? (
                    <p
                      id={`${passwordId}-error`}
                      className="text-destructive text-xs"
                      role="alert"
                    >
                      {fieldErrors.password}
                    </p>
                  ) : null}
                  {strength ? (
                    <div className="space-y-1 pt-0.5">
                      <div className="flex gap-1" aria-hidden="true">
                        {[1, 2, 3].map((level) => (
                          <span
                            key={level}
                            className={cn(
                              "h-1 flex-1 rounded-full transition-colors",
                              level <= strength.score
                                ? strength.barClass
                                : "bg-muted"
                            )}
                          />
                        ))}
                      </div>
                      <p className="text-muted-foreground text-[11px]">
                        密码强度：
                        <span className={cn("font-medium", strength.textClass)}>
                          {strength.label}
                        </span>
                      </p>
                    </div>
                  ) : null}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor={confirmId}>确认新密码</Label>
                  <PasswordInput
                    id={confirmId}
                    name="resetConfirmPassword"
                    autoComplete="new-password"
                    placeholder="请再次输入新密码以确认"
                    leadingIcon={<LockKeyhole className="size-4" />}
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      clearError("confirmPassword");
                    }}
                    disabled={submitting}
                    maxLength={PASSWORD_MAX_LENGTH}
                    aria-invalid={Boolean(fieldErrors.confirmPassword)}
                    aria-describedby={
                      fieldErrors.confirmPassword ? `${confirmId}-error` : undefined
                    }
                  />
                  {fieldErrors.confirmPassword ? (
                    <p
                      id={`${confirmId}-error`}
                      className="text-destructive text-xs"
                      role="alert"
                    >
                      {fieldErrors.confirmPassword}
                    </p>
                  ) : null}
                </div>

                <p className="text-muted-foreground text-[11px] leading-relaxed">
                  密码长度需为 {PASSWORD_MIN_LENGTH}-{PASSWORD_MAX_LENGTH} 位；重置后旧密码立即失效，并强制该玩家所有游戏会话下线。
                </p>
              </div>
            )}

            {submitError ? (
              <Alert variant="destructive" className="animate-fade-in py-2.5">
                <CircleAlert />
                <AlertTitle className="text-xs">重置密码失败</AlertTitle>
                <AlertDescription className="text-xs">{submitError}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        )}

        <DialogFooter>
          {result ? (
            <Button onClick={() => onOpenChange(false)}>完成</Button>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={submitting}
                onClick={() => onOpenChange(false)}
              >
                取消
              </Button>
              <Button
                disabled={submitting || !accountUsername}
                onClick={() => void handleSubmit()}
              >
                {submitting ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <KeyRound className="size-4" />
                )}
                {submitting ? "正在重置…" : "确认重置密码"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
