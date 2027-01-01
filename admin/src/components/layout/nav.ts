import {
  Castle,
  Database,
  LayoutDashboard,
  Mail,
  MessageSquareText,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  title: string;
  path: string;
  icon: LucideIcon;
  description: string;
  /** 是否仅在路径完全匹配时高亮（用于首页/仪表盘） */
  end?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  {
    title: "总览仪表盘",
    path: "/",
    icon: LayoutDashboard,
    description: "服务器运行状态与核心指标",
    end: true,
  },
  {
    title: "账号与角色",
    path: "/players",
    icon: Users,
    description: "搜索角色、发放资源与账号封禁",
  },
  {
    title: "邮件与公告",
    path: "/mail",
    icon: Mail,
    description: "发送系统邮件与全服公告",
  },
  {
    title: "仙盟管理",
    path: "/guilds",
    icon: Castle,
    description: "查看与维护仙盟信息",
  },
  {
    title: "聊天与日志",
    path: "/chat-logs",
    icon: MessageSquareText,
    description: "聊天监管与协议请求日志",
  },
  {
    title: "配置与世界",
    path: "/config-world",
    icon: Database,
    description: "配置表浏览与世界状态",
  },
];

export function getNavItemByPath(pathname: string): NavItem | undefined {
  const clean = pathname.replace(/\/+$/, "") || "/";
  return NAV_ITEMS.find((item) =>
    item.end
      ? clean === "/"
      : clean === item.path || clean.startsWith(`${item.path}/`)
  );
}
