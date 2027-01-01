import * as React from "react";
import { useNavigate } from "react-router-dom";
import {
  CircleAlert,
  Info,
  KeyRound,
  Loader2,
  LockKeyhole,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";

import { getErrorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  evaluatePasswordStrength,
} from "@/lib/password";
import { cn } from "@/lib/utils";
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

export interface ChangePasswordDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type PasswordFieldKey = "currentPassword" | "newPassword" | "confirmPassword";

type FieldErrors = Partial<Record<PasswordFieldKey, string>>;

export function ChangePasswordDialog({
  open,
  onOpenChange,
}: ChangePasswordDialogProps) {
  const navigate = useNavigate();
  const { user, changePassword } = useAuth();
  const baseId = React.useId();

  const [currentPassword, setCurrentPassword] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  const fieldIds: Record<PasswordFieldKey, string> = {
    currentPassword: `${baseId}-current-password`,
    newPassword: `${baseId}-new-password`,
    confirmPassword: `${baseId}-confirm-password`,
  };

  const strength = React.useMemo(
    () => evaluatePasswordStrength(newPassword),
    [newPassword]
  );

  const resetForm = React.useCallback(() => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setFieldErrors({});
    setSubmitError(null);
  }, []);

  React.useEffect(() => {
    resetForm();
  }, [open, resetForm]);

  const clearError = (key: PasswordFieldKey) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    if (submitError) setSubmitError(null);
  };

  const validate = (): FieldErrors => {
    const errors: FieldErrors = {};
    if (!currentPassword) {
      errors.currentPassword = "请输入当前密码";
    }
    if (!newPassword) {
      errors.newPassword = "请输入新密码";
    } else if (
      newPassword.length < PASSWORD_MIN_LENGTH ||
      newPassword.length > PASSWORD_MAX_LENGTH
    ) {
      errors.newPassword = `新密码长度需为 ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} 位`;
    } else if (currentPassword && newPassword === currentPassword) {
      errors.newPassword = "新密码不能与当前密码相同";
    }
    if (!confirmPassword) {
      errors.confirmPassword = "请再次输入新密码";
    } else if (confirmPassword !== newPassword) {
      errors.confirmPassword = "两次输入的新密码不一致";
    }
    return errors;
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const errors = validate();
    const errorKeys = Object.keys(errors) as PasswordFieldKey[];
    if (errorKeys.length > 0) {
      setFieldErrors(errors);
      setSubmitError(null);
      const firstKey = (
        [
          "currentPassword",
          "newPassword",
          "confirmPassword",
        ] as PasswordFieldKey[]
      ).find((key) => errors[key]);
      if (firstKey) document.getElementById(fieldIds[firstKey])?.focus();
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await changePassword({
        currentPassword,
        newPassword,
        confirmPassword,
      });
      const successMessage = result.message || "密码修改成功";

      if (result.requireRelogin) {
        toast.success(successMessage, {
          description: "请使用新密码重新登录管理后台。",
        });
        onOpenChange(false);
        navigate("/login", {
          replace: true,
          state: {
            username: result.username || user?.username,
            passwordChanged: true,
          },
        });
        return;
      }

      toast.success(successMessage, {
        description: result.token
          ? "当前会话已自动更新，无需重新登录。"
          : "新密码已立即生效，旧密码已失效。",
      });
      onOpenChange(false);
    } catch (err) {
      const message = getErrorMessage(err, "修改密码失败，请稍后重试");
      setSubmitError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const username = user?.username || "admin";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
    >
      <DialogContent
        className="gap-0 overflow-hidden p-0 sm:max-w-[440px]"
        aria-busy={submitting}
      >
        <div className="from-primary via-gold to-primary/30 h-1 w-full shrink-0 bg-gradient-to-r" />
        <div className="space-y-5 p-6">
          <DialogHeader className="gap-1.5 text-left">
            <div className="text-primary bg-primary/8 border-primary/20 mb-1 inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium">
              <ShieldCheck className="size-3.5" />
              账号安全
            </div>
            <DialogTitle className="font-display flex items-center gap-2 pr-6 text-xl tracking-wide">
              <KeyRound className="text-primary size-5 shrink-0" />
              修改管理员密码
            </DialogTitle>
            <DialogDescription className="leading-relaxed">
              当前账号：
              <span className="text-foreground font-medium">{username}</span>
              。修改成功后旧密码立即失效，所有旧会话将被吊销并自动签发新会话。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            {submitError ? (
              <Alert variant="destructive" className="animate-fade-in py-2.5">
                <CircleAlert />
                <AlertTitle className="text-xs">修改密码失败</AlertTitle>
                <AlertDescription className="text-xs">
                  {submitError}
                </AlertDescription>
              </Alert>
            ) : null}

            {/* 当前密码 */}
            <div className="space-y-1.5">
              <Label htmlFor={fieldIds.currentPassword}>当前密码</Label>
              <PasswordInput
                id={fieldIds.currentPassword}
                name="currentPassword"
                autoComplete="current-password"
                placeholder="请输入当前登录密码"
                leadingIcon={<LockKeyhole className="size-4" />}
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  clearError("currentPassword");
                }}
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.currentPassword)}
                aria-describedby={
                  fieldErrors.currentPassword
                    ? `${fieldIds.currentPassword}-error`
                    : undefined
                }
                autoFocus
              />
              {fieldErrors.currentPassword ? (
                <p
                  id={`${fieldIds.currentPassword}-error`}
                  className="text-destructive text-xs"
                  role="alert"
                >
                  {fieldErrors.currentPassword}
                </p>
              ) : null}
            </div>

            {/* 新密码 */}
            <div className="space-y-1.5">
              <Label htmlFor={fieldIds.newPassword}>新密码</Label>
              <PasswordInput
                id={fieldIds.newPassword}
                name="newPassword"
                autoComplete="new-password"
                placeholder={`请输入新密码（${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} 位）`}
                leadingIcon={<LockKeyhole className="size-4" />}
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  clearError("newPassword");
                  clearError("confirmPassword");
                }}
                disabled={submitting}
                maxLength={PASSWORD_MAX_LENGTH}
                aria-invalid={Boolean(fieldErrors.newPassword)}
                aria-describedby={
                  fieldErrors.newPassword
                    ? `${fieldIds.newPassword}-error`
                    : undefined
                }
              />
              {fieldErrors.newPassword ? (
                <p
                  id={`${fieldIds.newPassword}-error`}
                  className="text-destructive text-xs"
                  role="alert"
                >
                  {fieldErrors.newPassword}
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

            {/* 确认新密码 */}
            <div className="space-y-1.5">
              <Label htmlFor={fieldIds.confirmPassword}>确认新密码</Label>
              <PasswordInput
                id={fieldIds.confirmPassword}
                name="confirmPassword"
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
                  fieldErrors.confirmPassword
                    ? `${fieldIds.confirmPassword}-error`
                    : undefined
                }
              />
              {fieldErrors.confirmPassword ? (
                <p
                  id={`${fieldIds.confirmPassword}-error`}
                  className="text-destructive text-xs"
                  role="alert"
                >
                  {fieldErrors.confirmPassword}
                </p>
              ) : null}
            </div>

            <p className="text-muted-foreground flex items-start gap-1.5 rounded-md border border-dashed px-3 py-2 text-[11px] leading-relaxed">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              <span>
                密码长度需为 {PASSWORD_MIN_LENGTH}-{PASSWORD_MAX_LENGTH} 位，不能与当前密码相同；建议混合大小写字母、数字与符号，并妥善保管新密码。
              </span>
            </p>

            <DialogFooter className="gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={() => onOpenChange(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={submitting} className="min-w-[116px]">
                {submitting ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    正在保存…
                  </>
                ) : (
                  <>
                    <ShieldCheck className="size-4" />
                    确认修改
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}
