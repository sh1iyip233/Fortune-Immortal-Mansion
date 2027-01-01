import * as React from "react";
import {
  AlertCircle,
  CheckCircle2,
  Gift,
  Info,
  Loader2,
  Mail,
  Megaphone,
  Package,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { apiRequest, getErrorMessage } from "@/lib/api";
import { cn, formatTimestamp } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  ConfirmDialog,
  EmptyState,
  PageHeader,
} from "@/components/features/shared";
import { ItemPickerDialog } from "@/components/features/ItemPickerDialog";
import {
  CURRENCY_LIST,
  QUICK_ITEM_PRESETS,
  currencyName,
  parsePositiveInt,
  parseRoleIds,
} from "@/components/features/game";
import type { BroadcastResult, MailSendResult } from "@/components/features/types";

interface AttachmentRow {
  key: number;
  id: string;
  count: string;
  name?: string;
}

const MAIL_TITLE_MAX = 60;
const MAIL_CONTENT_MAX = 1000;
const BROADCAST_MAX = 500;

const BROADCAST_TEMPLATES: Array<{ label: string; text: string }> = [
  {
    label: "维护公告",
    text: "【维护公告】仙府将于今日 24:00 进行例行维护，预计耗时 30 分钟，请诸位道友提前下线，以免造成损失。",
  },
  {
    label: "活动开启",
    text: "【活动开启】仙途盛会现已开启！限时挑战、丰厚奖励等你来拿，祝诸位道友仙途顺遂、早日登仙。",
  },
  {
    label: "补偿发放",
    text: "【补偿公告】因服务器波动给诸位道友带来不便，现奉上灵玉×500、灵石×5000 作为补偿，请前往邮件领取。",
  },
];

export default function MailBroadcastPage() {
  return (
    <div>
      <PageHeader
        icon={Mail}
        title="邮件与公告"
        description="向全服或指定角色发放系统邮件与附件，并推送实时全服系统公告。"
      />

      <Tabs defaultValue="mail">
        <TabsList className="mb-4">
          <TabsTrigger value="mail" className="gap-1.5">
            <Mail className="size-4" />
            发送系统邮件
          </TabsTrigger>
          <TabsTrigger value="broadcast" className="gap-1.5">
            <Megaphone className="size-4" />
            全服系统公告
          </TabsTrigger>
        </TabsList>

        <TabsContent value="mail">
          <MailComposer />
        </TabsContent>
        <TabsContent value="broadcast">
          <BroadcastComposer />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ========================================================================== */
/*                               发送系统邮件                                 */
/* ========================================================================== */

function MailComposer() {
  const [targetMode, setTargetMode] = React.useState<"all" | "roles">("all");
  const [roleIdsText, setRoleIdsText] = React.useState("");
  const [senderName, setSenderName] = React.useState("系统");
  const [title, setTitle] = React.useState("");
  const [content, setContent] = React.useState("");
  const [expireDays, setExpireDays] = React.useState("30");
  const [attachments, setAttachments] = React.useState<AttachmentRow[]>([]);
  const seqRef = React.useRef(0);

  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pickerMode, setPickerMode] = React.useState<{ kind: "new" } | { kind: "edit"; key: number }>({
    kind: "new",
  });

  const [formError, setFormError] = React.useState("");
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [result, setResult] = React.useState<MailSendResult | null>(null);
  const [resultTarget, setResultTarget] = React.useState("");

  const nextKey = () => {
    seqRef.current += 1;
    return seqRef.current;
  };

  const parsedRoles = React.useMemo(() => parseRoleIds(roleIdsText), [roleIdsText]);

  const addAttachment = (row?: Omit<AttachmentRow, "key">) => {
    setAttachments((prev) => [
      ...prev,
      { key: nextKey(), id: row?.id ?? "", count: row?.count ?? "1", name: row?.name },
    ]);
  };

  const attachmentLabel = (row: AttachmentRow): string => {
    if (row.name) return row.name;
    const id = row.id.trim();
    if (!id) return "待填写物品 ID";
    const meta = CURRENCY_LIST.find((c) => c.id === id);
    return meta ? meta.name : `物品 #${id}`;
  };

  const attachmentIsCurrency = (idRaw: string): boolean => {
    const id = idRaw.trim();
    return Boolean(id) && CURRENCY_LIST.some((c) => c.id === id);
  };

  const updateAttachment = (key: number, patch: Partial<AttachmentRow>) => {
    setAttachments((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const removeAttachment = (key: number) => {
    setAttachments((prev) => prev.filter((r) => r.key !== key));
  };

  const resetForm = () => {
    setTargetMode("all");
    setRoleIdsText("");
    setSenderName("系统");
    setTitle("");
    setContent("");
    setExpireDays("30");
    setAttachments([]);
    setFormError("");
    setResult(null);
  };

  const validate = (): { ok: true; payload: Record<string, unknown> } | { ok: false; message: string } => {
    const t = title.trim();
    const c = content.trim();
    if (!t) return { ok: false, message: "请填写邮件标题。" };
    if (t.length > MAIL_TITLE_MAX) return { ok: false, message: `邮件标题最长 ${MAIL_TITLE_MAX} 个字符。` };
    if (!c) return { ok: false, message: "请填写邮件正文。" };
    if (c.length > MAIL_CONTENT_MAX) return { ok: false, message: `邮件正文最长 ${MAIL_CONTENT_MAX} 个字符。` };
    if (targetMode === "roles") {
      if (parsedRoles.invalid.length > 0) {
        return {
          ok: false,
          message: `角色 ID 列表中存在无效项：${parsedRoles.invalid.slice(0, 5).join("、")}（仅支持正整数 ID）。`,
        };
      }
      if (parsedRoles.ids.length === 0) {
        return { ok: false, message: "请填写至少一个目标角色 ID，或切换为发送给全服玩家。" };
      }
    }
    const days = Number(expireDays);
    if (!Number.isFinite(days) || days < 1 || days > 365) {
      return { ok: false, message: "附件有效期需为 1 - 365 天。" };
    }
    const atts: Array<{ id: string; count: number }> = [];
    for (const row of attachments) {
      if (!row.id.trim() && !row.count.trim()) continue;
      if (!/^\d+$/.test(row.id.trim())) {
        return { ok: false, message: `附件物品/货币 ID 「${row.id || "空"}」必须为数字。` };
      }
      const count = parsePositiveInt(row.count);
      if (count === null) {
        return {
          ok: false,
          message: `附件 #${row.id}（${attachmentLabel(row)}）的数量需为正整数。`,
        };
      }
      atts.push({ id: row.id.trim(), count });
    }
    const body: Record<string, unknown> = {
      target: targetMode === "all" ? "all" : "roles",
      all: targetMode === "all",
      title: t,
      content: c,
      senderName: senderName.trim() || "系统",
      expireDays: Math.round(days),
    };
    if (targetMode === "roles") body.roleIds = parsedRoles.ids;
    if (atts.length > 0) body.attachments = atts;
    return { ok: true, payload: body };
  };

  const handleAskConfirm = () => {
    const check = validate();
    if (!check.ok) {
      setFormError(check.message);
      toast.error(check.message);
      return;
    }
    setFormError("");
    setConfirmOpen(true);
  };

  const handleSend = async () => {
    const check = validate();
    if (!check.ok) {
      setFormError(check.message);
      setConfirmOpen(false);
      return;
    }
    setSending(true);
    try {
      const res = await apiRequest<MailSendResult>("/mail/send", {
        method: "POST",
        body: check.payload,
      });
      const sent = Number(res.sent) || 0;
      const failed = Array.isArray(res.failed) ? res.failed : [];
      setResult({ ...res, sent, failed });
      setResultTarget(
        targetMode === "all"
          ? "全服角色"
          : `指定角色（${parsedRoles.ids.length} 个）`
      );
      setConfirmOpen(false);
      if (failed.length > 0) {
        toast.warning(`邮件已发送 ${sent} 封，但有 ${failed.length} 个目标失败`);
      } else {
        toast.success(`系统邮件发送成功，共送达 ${sent} 个角色`);
      }
    } catch (e) {
      const msg = getErrorMessage(e, "系统邮件发送失败");
      setFormError(msg);
      setConfirmOpen(false);
      toast.error(msg);
    } finally {
      setSending(false);
    }
  };

  const openPicker = (mode: { kind: "new" } | { kind: "edit"; key: number }) => {
    setPickerMode(mode);
    setPickerOpen(true);
  };

  const validAttachmentPreview = attachments
    .filter((a) => /^\d+$/.test(a.id.trim()) && parsePositiveInt(a.count) !== null)
    .map((a) => {
      const id = a.id.trim();
      const isCurrency = CURRENCY_LIST.some((c) => c.id === id);
      return {
        id,
        count: Number(a.count),
        name: a.name || (isCurrency ? currencyName(id) : `物品 #${id}`),
      };
    });

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-4">
        {result ? (
          <Alert
            className={cn(
              result.failed && result.failed.length > 0
                ? "border-amber-500/40 bg-amber-500/5"
                : "border-emerald-500/40 bg-emerald-500/5"
            )}
          >
            <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
            <AlertTitle>系统邮件发送结果</AlertTitle>
            <AlertDescription className="space-y-1.5">
              <p>
                发送目标：{resultTarget} · 成功送达{" "}
                <strong>{result.sent}</strong> 个角色
                {typeof result.totalTargets === "number" ? ` / 目标总数 ${result.totalTargets}` : ""}
                {result.failed && result.failed.length > 0
                  ? ` · 失败 ${result.failed.length} 个`
                  : ""}
              </p>
              {result.failed && result.failed.length > 0 ? (
                <ul className="text-muted-foreground list-inside list-disc text-xs">
                  {result.failed.slice(0, 8).map((f) => (
                    <li key={f.roleId}>
                      角色 #{f.roleId}：{f.error || "发送失败"}
                    </li>
                  ))}
                  {result.failed.length > 8 ? <li>… 另有 {result.failed.length - 8} 个失败目标</li> : null}
                </ul>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2 text-base">
              <Mail className="size-4" />
              邮件内容
            </CardTitle>
            <CardDescription>
              邮件将写入目标角色的存档邮箱，玩家上线后可在邮件中领取附件。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 pt-4">
            {/* 目标选择 */}
            <div className="space-y-2">
              <Label>发送目标</Label>
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setTargetMode("all")}
                  className={cn(
                    "flex items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                    targetMode === "all"
                      ? "border-primary bg-primary/5 ring-primary/20 ring-2"
                      : "hover:bg-muted/50"
                  )}
                >
                  <Users className={cn("mt-0.5 size-4", targetMode === "all" ? "text-primary" : "text-muted-foreground")} />
                  <div>
                    <p className="text-sm font-medium">全服玩家</p>
                    <p className="text-muted-foreground text-xs">向当前所有角色存档发送系统邮件</p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setTargetMode("roles")}
                  className={cn(
                    "flex items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                    targetMode === "roles"
                      ? "border-primary bg-primary/5 ring-primary/20 ring-2"
                      : "hover:bg-muted/50"
                  )}
                >
                  <Search className={cn("mt-0.5 size-4", targetMode === "roles" ? "text-primary" : "text-muted-foreground")} />
                  <div>
                    <p className="text-sm font-medium">指定角色 ID</p>
                    <p className="text-muted-foreground text-xs">精确选择若干目标角色定向发放</p>
                  </div>
                </button>
              </div>

              {targetMode === "roles" ? (
                <div className="space-y-1.5 rounded-lg border p-3">
                  <Label htmlFor="mail-role-ids" className="text-xs">
                    角色 ID 列表（使用换行、空格或逗号分隔）
                  </Label>
                  <Textarea
                    id="mail-role-ids"
                    rows={3}
                    className="font-mono text-xs"
                    placeholder="例如：10001, 10002, 10003"
                    value={roleIdsText}
                    onChange={(e) => setRoleIdsText(e.target.value)}
                  />
                  <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-[11px]">
                    <span>已解析 {parsedRoles.ids.length} 个有效角色 ID</span>
                    {parsedRoles.invalid.length > 0 ? (
                      <span className="text-destructive">
                        · 无效项：{parsedRoles.invalid.slice(0, 6).join("、")}
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="mail-sender">发件人名称</Label>
                <Input
                  id="mail-sender"
                  maxLength={20}
                  placeholder="系统"
                  value={senderName}
                  onChange={(e) => setSenderName(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mail-expire">附件有效期（天）</Label>
                <Input
                  id="mail-expire"
                  inputMode="numeric"
                  value={expireDays}
                  onChange={(e) => setExpireDays(e.target.value.replace(/[^\d]/g, ""))}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="mail-title">邮件标题</Label>
                <span className="text-muted-foreground text-[11px]">
                  {title.length} / {MAIL_TITLE_MAX}
                </span>
              </div>
              <Input
                id="mail-title"
                maxLength={MAIL_TITLE_MAX}
                placeholder="例如：仙途维护补偿"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="mail-content">邮件正文</Label>
                <span className="text-muted-foreground text-[11px]">
                  {content.length} / {MAIL_CONTENT_MAX}
                </span>
              </div>
              <Textarea
                id="mail-content"
                rows={5}
                maxLength={MAIL_CONTENT_MAX}
                placeholder="感谢诸位道友对造化仙府的支持，特奉上补偿薄礼，请查收。"
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
            </div>

            {/* 附件 */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <Label className="flex items-center gap-1.5">
                    <Gift className="size-3.5" />
                    邮件附件
                  </Label>
                  <p className="text-muted-foreground mt-0.5 text-xs">
                    支持货币与物品；可直接输入 ID，或从物品配置表搜索选择。
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => addAttachment({ id: "", count: "1" })}
                  >
                    <Plus className="size-3.5" />
                    添加附件
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => openPicker({ kind: "new" })}
                  >
                    <Search className="size-3.5" />
                    配置表选择
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <span className="text-muted-foreground self-center text-[11px]">快捷货币：</span>
                {CURRENCY_LIST.slice(0, 6).map((c) => (
                  <Button
                    key={c.id}
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 border border-dashed text-xs"
                    onClick={() =>
                      addAttachment({
                        id: c.id,
                        count: c.id === "15" ? "100" : "1000",
                        name: c.name,
                      })
                    }
                  >
                    <Plus className="size-3" />
                    {c.name}
                  </Button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <span className="text-muted-foreground self-center text-[11px]">常用物品：</span>
                {QUICK_ITEM_PRESETS.slice(0, 4).map((it) => (
                  <Button
                    key={it.id}
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 border border-dashed text-xs"
                    onClick={() =>
                      addAttachment({ id: it.id, count: String(it.defaultCount), name: it.name })
                    }
                  >
                    <Package className="size-3" />
                    {it.name} ×{it.defaultCount}
                  </Button>
                ))}
              </div>

              {attachments.length === 0 ? (
                <EmptyState
                  icon={Gift}
                  title="暂未添加附件"
                  description="不含附件的纯文本通知邮件也可直接发送。"
                  className="rounded-lg border border-dashed py-7"
                />
              ) : (
                <div className="space-y-2 rounded-lg border p-3">
                  {attachments.map((row) => {
                    const isCurrency = attachmentIsCurrency(row.id);
                    return (
                      <div key={row.key} className="flex flex-wrap items-center gap-2">
                        <Badge variant={isCurrency ? "gold" : "info"} className="w-11 justify-center">
                          {isCurrency ? "货币" : "物品"}
                        </Badge>
                        <Input
                          className="h-8 w-28 font-mono text-xs"
                          placeholder="物品 ID"
                          inputMode="numeric"
                          value={row.id}
                          onChange={(e) =>
                            updateAttachment(row.key, {
                              id: e.target.value.replace(/[^\d]/g, ""),
                              name: undefined,
                            })
                          }
                        />
                        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
                          {attachmentLabel(row)}
                        </span>
                        <div className="flex items-center gap-1">
                          <span className="text-muted-foreground text-xs">×</span>
                          <Input
                            className="h-8 w-28 font-mono text-xs"
                            placeholder="数量"
                            inputMode="numeric"
                            value={row.count}
                            onChange={(e) =>
                              updateAttachment(row.key, {
                                count: e.target.value.replace(/[^\d]/g, ""),
                              })
                            }
                          />
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          aria-label="从配置表选择物品"
                          title="从配置表搜索物品"
                          onClick={() => openPicker({ kind: "edit", key: row.key })}
                        >
                          <Search className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label="移除附件"
                          onClick={() => removeAttachment(row.key)}
                        >
                          <Trash2 className="text-destructive size-3.5" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {formError ? (
              <Alert variant="destructive" className="py-2.5">
                <AlertCircle className="size-4" />
                <AlertTitle className="text-xs">请检查表单</AlertTitle>
                <AlertDescription className="text-xs">{formError}</AlertDescription>
              </Alert>
            ) : null}

            <Separator />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button type="button" variant="ghost" onClick={resetForm} disabled={sending}>
                <RefreshCw className="size-4" />
                清空表单
              </Button>
              <Button type="button" variant="gold" onClick={handleAskConfirm} disabled={sending}>
                <Send className="size-4" />
                发送系统邮件
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 右侧预览 */}
      <div className="space-y-4 xl:sticky xl:top-4 xl:self-start">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="size-4" />
              邮件实时预览
            </CardTitle>
            <CardDescription>玩家在游戏邮箱中看到的展示效果。</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-hidden rounded-xl border shadow-sm">
              <div className="from-primary/15 via-primary/5 bg-gradient-to-r to-transparent px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <div className="bg-primary text-primary-foreground flex size-9 shrink-0 items-center justify-center rounded-full shadow-sm">
                    <Mail className="size-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">
                      {title.trim() || "（邮件标题）"}
                    </p>
                    <p className="text-muted-foreground truncate text-[11px]">
                      发件人：{senderName.trim() || "系统"} · 有效期 {expireDays || "30"} 天
                    </p>
                  </div>
                </div>
              </div>
              <div className="space-y-3 px-4 py-3.5">
                <p className="min-h-[72px] text-sm leading-relaxed break-words whitespace-pre-wrap">
                  {content.trim() || "（邮件正文内容将在此处显示）"}
                </p>
                {validAttachmentPreview.length > 0 ? (
                  <div className="space-y-1.5">
                    <p className="text-muted-foreground flex items-center gap-1 text-[11px] font-medium">
                      <Gift className="size-3" />
                      附件（{validAttachmentPreview.length}）
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {validAttachmentPreview.map((a, idx) => (
                        <Badge key={`${a.id}-${idx}`} variant="gold" className="font-normal">
                          {a.name} × {a.count.toLocaleString("zh-CN")}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-muted-foreground text-[11px]">无附件</p>
                )}
                <div className="text-muted-foreground flex items-center justify-between border-t pt-2.5 text-[11px]">
                  <span>
                    收件人：
                    {targetMode === "all"
                      ? "全服所有角色"
                      : `${parsedRoles.ids.length || 0} 个指定角色`}
                  </span>
                  <span className="text-primary">领取附件</span>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Info className="size-4" />
              发送说明
            </CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground space-y-2 text-xs leading-relaxed">
            <p>· 货币 ID：1 通宝 / 2 灵玉 / 3 灵石 / 4 灵木 / 6 兽骨 / 15 体力 / 57 陨铁 / 40 仙尊经验。</p>
            <p>· 全服发送会遍历全部角色存档写入邮件，角色数量较多时请耐心等待响应。</p>
            <p>· 发送前会弹出二次确认，请核对目标与附件数量，避免误发。</p>
          </CardContent>
        </Card>
      </div>

      <ItemPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onSelect={(item) => {
          if (pickerMode.kind === "new") {
            addAttachment({ id: item.id, count: "1", name: item.name });
          } else {
            updateAttachment(pickerMode.key, { id: item.id, name: item.name });
            setAttachments((prev) =>
              prev.map((r) => (r.key === pickerMode.key && !r.count ? { ...r, count: "1" } : r))
            );
          }
          toast.success(`已选择物品 #${item.id} ${item.name ?? ""}`);
        }}
      />

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!sending) setConfirmOpen(open);
        }}
        title="确认发送系统邮件？"
        confirmLabel="确认发送"
        loading={sending}
        onConfirm={handleSend}
        description={
          <div className="space-y-1.5 text-sm">
            <p>
              发送目标：
              {targetMode === "all"
                ? "全服所有角色"
                : `指定 ${parsedRoles.ids.length} 个角色（${parsedRoles.ids.slice(0, 8).join("、")}${parsedRoles.ids.length > 8 ? "…" : ""}）`}
            </p>
            <p>邮件标题：{title.trim()}</p>
            <p>
              附件数量：{validAttachmentPreview.length} 项
              {validAttachmentPreview.length > 0
                ? `（${validAttachmentPreview.map((a) => `${a.name}×${a.count}`).join("，")}）`
                : ""}
            </p>
          </div>
        }
      />
    </div>
  );
}

/* ========================================================================== */
/*                              全服系统公告                                  */
/* ========================================================================== */

function BroadcastComposer() {
  const [content, setContent] = React.useState("");
  const [type, setType] = React.useState<"both" | "chat" | "marquee">("both");
  const [channelId, setChannelId] = React.useState("C1_serverId_1");
  const [senderName, setSenderName] = React.useState("系统公告");
  const [error, setError] = React.useState("");
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [result, setResult] = React.useState<BroadcastResult | null>(null);

  const validate = (): { ok: true; payload: Record<string, unknown> } | { ok: false; message: string } => {
    const c = content.trim();
    if (!c) return { ok: false, message: "请填写公告内容。" };
    if (c.length > BROADCAST_MAX) {
      return { ok: false, message: `公告内容最长 ${BROADCAST_MAX} 个字符。` };
    }
    return {
      ok: true,
      payload: {
        content: c,
        type,
        channelId,
        senderName: senderName.trim() || "系统公告",
      },
    };
  };

  const handleAskConfirm = () => {
    const check = validate();
    if (!check.ok) {
      setError(check.message);
      toast.error(check.message);
      return;
    }
    setError("");
    setConfirmOpen(true);
  };

  const handleBroadcast = async () => {
    const check = validate();
    if (!check.ok) {
      setError(check.message);
      setConfirmOpen(false);
      return;
    }
    setSending(true);
    try {
      const res = await apiRequest<BroadcastResult>("/broadcast", {
        method: "POST",
        body: check.payload,
      });
      setResult(res);
      setConfirmOpen(false);
      const notified = Number(res.onlineNotified) || 0;
      toast.success(`全服公告已推送，已通知 ${notified} 名在线玩家`);
    } catch (e) {
      const msg = getErrorMessage(e, "全服公告推送失败");
      setError(msg);
      setConfirmOpen(false);
      toast.error(msg);
    } finally {
      setSending(false);
    }
  };

  const typeLabel = { both: "聊天频道 + 跑马灯", chat: "仅聊天频道", marquee: "仅跑马灯广播" }[type];
  const channelLabel = {
    C1_serverId_1: "世界频道（全服）",
    C1_serverId_1_activity: "活动频道（活动）",
  }[channelId] ?? channelId;

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-4">
        {result ? (
          <Alert className="border-emerald-500/40 bg-emerald-500/5">
            <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
            <AlertTitle>全服系统公告已推送</AlertTitle>
            <AlertDescription className="space-y-1 text-xs">
              <p>
                公告消息 ID：<span className="font-mono">{result.messageId ?? "—"}</span> · 频道：
                {result.channelId || channelId} · 在线通知{" "}
                <strong>{Number(result.onlineNotified) || 0}</strong> 人
              </p>
              <p>推送时间：{formatTimestamp(result.timestamp ?? Date.now())}</p>
              {result.content ? <p className="text-foreground">内容：{result.content}</p> : null}
            </AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2 text-base">
              <Megaphone className="size-4" />
              公告配置
            </CardTitle>
            <CardDescription>
              公告将写入聊天记录并实时推送给所有在线玩家；请使用得体、准确的通知文案。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 pt-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>广播方式</Label>
                <Select value={type} onValueChange={(v) => setType(v as typeof type)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="both">聊天频道 + 跑马灯（推荐）</SelectItem>
                    <SelectItem value="chat">仅聊天频道消息</SelectItem>
                    <SelectItem value="marquee">仅跑马灯滚动广播</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>广播频道</Label>
                <Select value={channelId} onValueChange={setChannelId}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="C1_serverId_1">世界频道（全服）</SelectItem>
                    <SelectItem value="C1_serverId_1_activity">活动频道</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="broadcast-sender">发送者名称</Label>
              <Input
                id="broadcast-sender"
                maxLength={20}
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                placeholder="系统公告"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="broadcast-content">公告内容</Label>
                <span className="text-muted-foreground text-[11px]">
                  {content.length} / {BROADCAST_MAX}
                </span>
              </div>
              <Textarea
                id="broadcast-content"
                rows={5}
                maxLength={BROADCAST_MAX}
                placeholder="请输入要推送给全体在线玩家的系统公告内容…"
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
              <div className="flex flex-wrap gap-1.5 pt-1">
                <span className="text-muted-foreground self-center text-[11px]">快捷模板：</span>
                {BROADCAST_TEMPLATES.map((tpl) => (
                  <Button
                    key={tpl.label}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => {
                      setContent(tpl.text);
                      setError("");
                    }}
                  >
                    {tpl.label}
                  </Button>
                ))}
              </div>
            </div>

            {error ? (
              <Alert variant="destructive" className="py-2.5">
                <AlertCircle className="size-4" />
                <AlertTitle className="text-xs">请检查表单</AlertTitle>
                <AlertDescription className="text-xs">{error}</AlertDescription>
              </Alert>
            ) : null}

            <Separator />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={sending}
                onClick={() => {
                  setContent("");
                  setError("");
                  setResult(null);
                }}
              >
                <RefreshCw className="size-4" />
                清空内容
              </Button>
              <Button type="button" variant="gold" onClick={handleAskConfirm} disabled={sending}>
                <Radio className="size-4" />
                推送给在线玩家
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 右侧预览 */}
      <div className="space-y-4 xl:sticky xl:top-4 xl:self-start">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Megaphone className="size-4" />
              实时效果预览
            </CardTitle>
            <CardDescription>按当前广播方式模拟玩家端展示效果。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {type !== "chat" ? (
              <div className="space-y-1.5">
                <p className="text-muted-foreground text-[11px]">跑马灯横幅</p>
                <div className="relative overflow-hidden rounded-lg border border-amber-500/40 bg-gradient-to-r from-amber-500/20 via-amber-400/10 to-amber-500/20 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <Megaphone className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <p className="truncate text-xs font-medium text-amber-900 dark:text-amber-100">
                      {content.trim() || "全服系统公告预览：公告内容将在此滚动显示"}
                    </p>
                  </div>
                </div>
              </div>
            ) : null}

            {type !== "marquee" ? (
              <div className="space-y-1.5">
                <p className="text-muted-foreground text-[11px]">
                  聊天频道消息 · {channelLabel}
                </p>
                <div className="rounded-lg border p-3">
                  <div className="flex items-start gap-2.5">
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300">
                      <Megaphone className="size-4" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold">
                          {senderName.trim() || "系统公告"}
                        </span>
                        <Badge variant="gold" className="h-4 px-1.5 text-[10px]">
                          系统
                        </Badge>
                      </div>
                      <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                        {content.trim() || "公告内容将在此处显示为世界频道消息。"}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="text-muted-foreground space-y-1 rounded-lg border border-dashed p-3 text-[11px]">
              <p>
                广播方式：<span className="text-foreground">{typeLabel}</span>
              </p>
              <p>
                目标频道：<span className="text-foreground">{channelLabel}</span>
              </p>
              <p>
                送达范围：<span className="text-foreground">当前所有在线玩家（实时推送）</span>
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!sending) setConfirmOpen(open);
        }}
        title="确认推送全服系统公告？"
        confirmLabel="确认推送"
        loading={sending}
        onConfirm={handleBroadcast}
        description={
          <div className="space-y-1.5 text-sm">
            <p>广播方式：{typeLabel}</p>
            <p>目标频道：{channelLabel}</p>
            <p className="break-words">公告内容：{content.trim()}</p>
          </div>
        }
      />
    </div>
  );
}
