import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * shadcn/ui 标准 className 合并工具。
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** 将数字格式化为紧凑中文显示（12345 -> 1.2万）。 */
export function formatCompactNumber(value: number | null | undefined): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n) >= 100_000_000) return (n / 100_000_000).toFixed(2) + " 亿";
  if (Math.abs(n) >= 10_000) return (n / 10_000).toFixed(1) + " 万";
  return n.toLocaleString("zh-CN");
}

/** 将毫秒数格式化为「X天 X小时 X分」运行时间。 */
export function formatDuration(ms: number | null | undefined): string {
  const totalSec = Math.max(0, Math.floor(Number(ms ?? 0) / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (days > 0) return `${days} 天 ${hours} 小时 ${minutes} 分`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分 ${seconds} 秒`;
  if (minutes > 0) return `${minutes} 分 ${seconds} 秒`;
  return `${seconds} 秒`;
}

/** 字节数转可读内存大小。 */
export function formatBytes(bytes: number | null | undefined): string {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** 时间戳（毫秒或秒）格式化为本地时间字符串。 */
export function formatTimestamp(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  let ms = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(ms)) {
    const parsed = Date.parse(String(value));
    if (Number.isNaN(parsed)) return String(value);
    ms = parsed;
  }
  // 10 位秒级时间戳自动转毫秒
  if (ms > 0 && ms < 1e12) ms *= 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 相对时间：刚刚 / X 分钟前 / X 小时前 / 日期。 */
export function formatRelativeTime(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  let ms = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(ms)) {
    const parsed = Date.parse(String(value));
    if (Number.isNaN(parsed)) return String(value);
    ms = parsed;
  }
  if (ms > 0 && ms < 1e12) ms *= 1000;
  const diff = Date.now() - ms;
  if (diff < 0) return formatTimestamp(ms);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return formatTimestamp(ms);
}

/** 安全解析 JSON 字符串。 */
export function safeJsonParse<T = unknown>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** 复制文本到剪贴板（带降级）。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
