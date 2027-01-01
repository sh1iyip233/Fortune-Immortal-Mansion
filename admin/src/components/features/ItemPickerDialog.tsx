import * as React from "react";
import { Loader2, Package, Search } from "lucide-react";

import { apiRequest, getErrorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { ConfigTableData } from "@/components/features/types";
import { EmptyState, useDebouncedValue } from "@/components/features/shared";

export interface PickedItem {
  id: string;
  name?: string;
}

function itemLabel(row: Record<string, unknown>): string {
  const disp = row._displayName ?? row.displayName ?? row.cnName;
  if (typeof disp === "string" && disp.trim()) return disp;
  const name = row.name;
  if (typeof name === "string" && name.trim()) return name;
  return `物品 #${String(row.id ?? "")}`;
}

export function itemDisplayName(id: string | number, name?: string): string {
  if (name && name.trim()) return name;
  return `物品 #${id}`;
}

/**
 * 从配置表 `item_tbitems` 搜索并选择物品（供资源发放与邮件附件使用）。
 */
export function ItemPickerDialog({
  open,
  onOpenChange,
  onSelect,
  title = "从配置表选择物品",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (item: PickedItem) => void;
  title?: string;
}) {
  const [keyword, setKeyword] = React.useState("");
  const [exactId, setExactId] = React.useState("");
  const debounced = useDebouncedValue(keyword.trim(), 350);
  const [rows, setRows] = React.useState<Array<Record<string, unknown>>>([]);
  const [total, setTotal] = React.useState(0);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    apiRequest<ConfigTableData>("/tables/item_tbitems", {
      params: {
        page: 1,
        pageSize: 30,
        q: exactId.trim() ? "" : debounced,
        id: exactId.trim() || undefined,
      },
    })
      .then((res) => {
        if (cancelled) return;
        setRows(Array.isArray(res.rows) ? res.rows : []);
        setTotal(Number(res.total) || 0);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(getErrorMessage(err, "加载物品配置表失败"));
        setRows([]);
        setTotal(0);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, debounced, exactId]);

  const handlePick = (row: Record<string, unknown>) => {
    const id = String(row.id ?? "");
    if (!id) return;
    onSelect({ id, name: itemLabel(row) });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Package className="size-4" />
            {title}
          </DialogTitle>
          <DialogDescription>
            数据源：config_tables/item_tbitems.json，支持按名称/描述关键词搜索或输入精确 ID。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
            <Input
              className="pl-8"
              placeholder="搜索物品名称 / 描述关键词…"
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                setExactId("");
              }}
            />
          </div>
          <Input
            className="sm:w-36"
            placeholder="精确物品 ID"
            inputMode="numeric"
            value={exactId}
            onChange={(e) => {
              setExactId(e.target.value.replace(/[^\d]/g, ""));
              setKeyword("");
            }}
          />
        </div>

        <div className="text-muted-foreground flex items-center justify-between text-xs">
          <span>{loading ? "正在查询…" : `共匹配 ${total} 条配置`}</span>
          {exactId ? <span>精确查询 ID：{exactId}</span> : debounced ? <span>关键词：{debounced}</span> : <span>默认展示前 30 条</span>}
        </div>

        <ScrollArea className="h-[340px] rounded-lg border">
          {loading ? (
            <div className="text-muted-foreground flex h-full items-center justify-center gap-2 py-16 text-sm">
              <Loader2 className="size-4 animate-spin" />
              正在读取物品配置表…
            </div>
          ) : error ? (
            <EmptyState title="加载失败" description={error} />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={Package}
              title="未找到匹配的物品"
              description="请尝试更换关键词，或输入物品的精确数字 ID。"
            />
          ) : (
            <div className="divide-y">
              {rows.map((row, idx) => {
                const id = String(row.id ?? idx);
                const desc = typeof row.des === "string" ? row.des : "";
                return (
                  <div
                    key={id}
                    role="button"
                    tabIndex={0}
                    className="hover:bg-accent flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left transition-colors"
                    onClick={() => handlePick(row)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handlePick(row);
                      }
                    }}
                  >
                    <div className="bg-primary/10 text-primary flex size-9 shrink-0 items-center justify-center rounded-md border text-xs font-mono">
                      {id}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{itemLabel(row)}</p>
                      <p className="text-muted-foreground truncate text-xs">
                        {desc || `类型 ${String(row.type ?? "—")} · 品质 ${String(row.color ?? "—")}`}
                        {typeof row.icon === "string" && row.icon ? ` · ${row.icon}` : ""}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={(e) => {
                        e.stopPropagation();
                        handlePick(row);
                      }}
                    >
                      选择
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
