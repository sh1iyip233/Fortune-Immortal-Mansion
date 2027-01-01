/**
 * 造化仙府业务常量：货币、常用物品、频道与境界展示辅助。
 * 货币 ID 与后端角色存档 `items` 映射保持一致。
 */

export interface CurrencyMeta {
  id: string;
  name: string;
  desc: string;
  /** Tailwind 文本色，用于展示徽标 */
  tone: string;
}

export const CURRENCY_LIST: CurrencyMeta[] = [
  { id: "1", name: "通宝", desc: "通用绑定代金券", tone: "text-amber-600 dark:text-amber-400" },
  { id: "2", name: "灵玉", desc: "高级充值货币", tone: "text-sky-600 dark:text-sky-400" },
  { id: "3", name: "灵石", desc: "基础修炼资源", tone: "text-emerald-600 dark:text-emerald-400" },
  { id: "4", name: "灵木", desc: "仙府建设木材", tone: "text-lime-700 dark:text-lime-400" },
  { id: "6", name: "兽骨", desc: "灵兽培养材料", tone: "text-stone-600 dark:text-stone-300" },
  { id: "15", name: "体力", desc: "行军 / 探索体力", tone: "text-rose-600 dark:text-rose-400" },
  { id: "57", name: "陨铁", desc: "装备锻造玄铁", tone: "text-slate-600 dark:text-slate-300" },
  { id: "40", name: "仙尊经验", desc: "VIP 仙尊成长经验", tone: "text-violet-600 dark:text-violet-400" },
];

export const CURRENCY_MAP: Record<string, CurrencyMeta> = Object.fromEntries(
  CURRENCY_LIST.map((c) => [c.id, c])
);

export function currencyName(id: string | number): string {
  const key = String(id);
  return CURRENCY_MAP[key]?.name ?? `货币 #${key}`;
}

export interface QuickItemPreset {
  id: string;
  name: string;
  defaultCount: number;
  hint?: string;
}

/** 常用物品快捷选择（ID 对应 item_tbitems.json） */
export const QUICK_ITEM_PRESETS: QuickItemPreset[] = [
  { id: "70", name: "抽卡券", defaultCount: 10, hint: "仙灵招募" },
  { id: "12", name: "加速道具", defaultCount: 10, hint: "建筑加速" },
  { id: "13", name: "仙术加速", defaultCount: 5, hint: "加速类" },
  { id: "16", name: "行军加速", defaultCount: 10, hint: "SLG 行军" },
  { id: "8", name: "体力丹", defaultCount: 5, hint: "恢复体力" },
  { id: "42", name: "掌天印·碎片", defaultCount: 1, hint: "至宝" },
];

/** 快捷发放组合（一次性勾选的常用奖励） */
export interface QuickGrantPreset {
  key: string;
  label: string;
  items: Array<{ kind: "currency" | "item"; id: string; count: number; name?: string }>;
}

export const QUICK_GRANT_PRESETS: QuickGrantPreset[] = [
  { key: "lingyu-1000", label: "灵玉 ×1000", items: [{ kind: "currency", id: "2", count: 1000 }] },
  { key: "lingshi-10000", label: "灵石 ×10000", items: [{ kind: "currency", id: "3", count: 10000 }] },
  { key: "tili-200", label: "体力 ×200", items: [{ kind: "currency", id: "15", count: 200 }] },
  { key: "draw-10", label: "抽卡券 ×10", items: [{ kind: "item", id: "70", count: 10, name: "抽卡券" }] },
  {
    key: "starter-pack",
    label: "修行补给包",
    items: [
      { kind: "currency", id: "2", count: 500 },
      { kind: "currency", id: "3", count: 5000 },
      { kind: "item", id: "70", count: 5, name: "抽卡券" },
    ],
  },
];

/** 聊天频道类型显示名（对应 server/lib/chat.js） */
export const CHANNEL_TYPE_LABELS: Record<number, string> = {
  1: "世界",
  2: "仙盟",
  3: "群聊",
  6: "活动",
  [-1]: "私聊",
};

export function guardBannedText(banned: boolean | undefined, reason?: string | null): string {
  if (!banned) return "正常";
  return reason ? `已封禁：${reason}` : "已封禁";
}

/** 安全解析正整数，失败返回 null */
export function parsePositiveInt(raw: string): number | null {
  const cleaned = String(raw ?? "").trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

/** 将文本域中的角色 ID 列表解析为正整数数组（逗号/空白/分号/换行分隔） */
export function parseRoleIds(raw: string): { ids: number[]; invalid: string[] } {
  const tokens = String(raw ?? "")
    .split(/[\s,，;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const ids: number[] = [];
  const invalid: string[] = [];
  tokens.forEach((t) => {
    if (/^\d+$/.test(t)) {
      const n = Number(t);
      if (Number.isSafeInteger(n) && n > 0) {
        if (!ids.includes(n)) ids.push(n);
        return;
      }
    }
    invalid.push(t);
  });
  return { ids, invalid };
}
