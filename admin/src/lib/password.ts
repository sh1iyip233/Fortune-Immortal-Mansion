export const PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_MAX_LENGTH = 128;

export interface PasswordStrength {
  score: 1 | 2 | 3;
  label: "弱" | "中" | "强";
  barClass: string;
  textClass: string;
}

/** 评估新密码强度（仅用于 UI 提示，不阻断提交）。 */
export function evaluatePasswordStrength(password: string): PasswordStrength | null {
  if (!password) return null;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) =>
    re.test(password)
  ).length;

  let score: 1 | 2 | 3 = 1;
  if (password.length >= 8 && classes >= 2) score = 2;
  if (password.length >= 10 && classes >= 3) score = 3;

  if (score === 1) {
    return {
      score,
      label: "弱",
      barClass: "bg-destructive",
      textClass: "text-destructive",
    };
  }
  if (score === 2) {
    return {
      score,
      label: "中",
      barClass: "bg-amber-500",
      textClass: "text-amber-600 dark:text-amber-400",
    };
  }
  return {
    score,
    label: "强",
    barClass: "bg-emerald-500",
    textClass: "text-emerald-600 dark:text-emerald-400",
  };
}
