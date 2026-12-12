import { BookOpenText, FileText, GitCompareArrows, ShieldCheck, UserRound } from "lucide-react";

const secondaryItems = [
  { href: "/reports", label: "每周战报", icon: FileText },
  { href: "/compare", label: "成员对比", icon: GitCompareArrows },
  { href: "/", label: "木叶资料卷轴", icon: BookOpenText },
  { href: "/profile", label: "个人信息", icon: UserRound }
];

export function secondaryNavItems(isAdmin: boolean) {
  return isAdmin
    ? [...secondaryItems, { href: "/admin", label: "管理员页面", icon: ShieldCheck }]
    : secondaryItems;
}

export function isNavActive(pathname: string, href: string) {
  return pathname === href || (href !== "/" && pathname.startsWith(href + "/"));
}
