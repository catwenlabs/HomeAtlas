import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ArrowLeftRight,
  BarChart3,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  Menu,
  Scale,
  Settings,
  Tags,
  Upload,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";

import { authApi } from "../api/endpoints";
import { cn } from "../lib/utils";
import { useAuth } from "../store/auth";
import { ThemePicker } from "./ThemePicker";
import { Button } from "./ui";

interface NavItem {
  to: string;
  label: string;
  shortLabel?: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "总览", icon: LayoutDashboard },
  { to: "/transactions", label: "收支记录", shortLabel: "收支", icon: ArrowLeftRight },
  { to: "/accounts", label: "账户", icon: Wallet },
  { to: "/transfers", label: "转账", icon: ArrowLeftRight },
  { to: "/categories", label: "分类", icon: Tags },
  { to: "/assets", label: "资产负债", shortLabel: "资产", icon: Scale },
  { to: "/capital-strategy", label: "策略实验室", shortLabel: "策略", icon: FlaskConical },
  { to: "/statistics", label: "统计", icon: BarChart3 },
  { to: "/imports", label: "导入", icon: Upload },
  { to: "/settings", label: "设置", icon: Settings },
];

const MOBILE_PRIMARY_PATHS = new Set(["/", "/transactions", "/assets", "/accounts"]);
const MOBILE_PRIMARY_NAV: NavItem[] = [
  NAV_ITEMS[0], // 总览
  NAV_ITEMS[1], // 收支
  NAV_ITEMS[5], // 资产
  NAV_ITEMS[2], // 账户
];
const MOBILE_MORE_NAV: NavItem[] = NAV_ITEMS.filter((item) => !MOBILE_PRIMARY_PATHS.has(item.to));

export function AppShell() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const user = useAuth((state) => state.user);
  const household = useAuth((state) => state.household);
  const clear = useAuth((state) => state.clear);
  const [loggingOut, setLoggingOut] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const currentNav =
    NAV_ITEMS.find((item) =>
      item.to === "/" ? pathname === "/" : pathname.startsWith(item.to),
    ) ?? NAV_ITEMS[0];
  const CurrentIcon = currentNav.icon;
  const isMoreActive = MOBILE_MORE_NAV.some((item) => pathname.startsWith(item.to));

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await authApi.logout();
    } catch {
      // The token is stateless; a failed logout must not trap the user.
    } finally {
      clear();
      setLoggingOut(false);
      setMoreOpen(false);
      await navigate({ to: "/login" });
    }
  }

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden lg:flex-row">
      {/* Fixed left sidebar with internal nav scrolling (desktop) */}
      <aside className="hidden h-full w-48 shrink-0 flex-col border-r border-base-content/10 bg-base-100/85 backdrop-blur lg:flex">
        <div className="flex h-14 shrink-0 items-center border-b border-base-content/10 px-4">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary text-xs font-semibold text-primary-content">
              HA
            </span>
            <span className="leading-tight">
              <span className="block text-sm font-semibold tracking-tight text-base-content">
                HomeAtlas
              </span>
              <span className="block text-[11px] text-base-content/50">家庭财务全景</span>
            </span>
          </Link>
        </div>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-2.5 py-3">
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              activeOptions={{ exact: item.to === "/" }}
              className="flex w-full shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-base-content/65 transition hover:bg-base-200 hover:text-base-content"
              activeProps={{ className: "bg-primary/15 text-primary font-medium" }}
            >
              <item.icon className="h-4 w-4 shrink-0" />
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="shrink-0 border-t border-base-content/10 p-2.5">
          <div className="rounded-2xl border border-base-content/10 bg-base-200/70 p-2.5">
            <p className="truncate text-sm font-medium text-base-content">
              {household?.name ?? "家庭"}
            </p>
            <p className="mt-0.5 truncate text-xs text-base-content/55">
              {user?.display_name ?? user?.username} · {user?.role === "owner" ? "管理员" : "成员"}
            </p>
            <Button
              variant="ghost"
              className="btn-sm mt-2 h-8 w-full justify-start px-2 text-xs"
              onClick={handleLogout}
              disabled={loggingOut}
            >
              <LogOut className="h-3.5 w-3.5" />
              {loggingOut ? "退出中…" : "退出登录"}
            </Button>
          </div>
        </div>
      </aside>

      {/* Main pane: fixed top bar + internally scrollable content + mobile bottom tab bar */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Desktop fixed top bar */}
        <header className="relative z-30 hidden h-14 shrink-0 border-b border-base-content/10 bg-base-100/80 backdrop-blur lg:flex">
          <div className="mx-auto flex w-full max-w-[1600px] items-center justify-between px-6 lg:px-8">
            <div className="flex items-center gap-2.5 text-sm font-semibold text-base-content">
              <CurrentIcon className="h-4 w-4 text-primary" />
              <span>{currentNav.label}</span>
            </div>
            <div className="flex items-center gap-3 text-xs text-base-content/60">
              <ThemePicker align="right" />
              <span className="text-base-content/20">|</span>
              <span>{household?.name ?? "家庭"}</span>
              <span className="text-base-content/25">·</span>
              <span>{user?.display_name ?? user?.username}</span>
            </div>
          </div>
        </header>

        {/* Mobile compact top bar */}
        <header className="pt-safe relative z-30 shrink-0 border-b border-base-content/10 bg-base-100/90 backdrop-blur lg:hidden">
          <div className="flex h-13 items-center justify-between gap-2 px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <Link
                to="/"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary text-xs font-semibold text-primary-content shadow-sm"
              >
                HA
              </Link>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-base-content">
                  {currentNav.label}
                </p>
                <p className="truncate text-[11px] text-base-content/50">
                  {household?.name ?? "HomeAtlas"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <ThemePicker align="right" compact />
              <button
                type="button"
                onClick={() => setMoreOpen(true)}
                aria-label="打开更多菜单"
                className="btn btn-ghost btn-sm h-9 gap-1.5 rounded-xl border border-base-content/10 bg-base-100 px-2.5 text-xs font-medium text-base-content/75"
              >
                <span className="max-w-16 truncate">{user?.display_name ?? user?.username}</span>
                <Menu className="h-4 w-4 shrink-0 opacity-60" />
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 overflow-x-hidden overflow-y-auto">
          <div className="mx-auto w-full max-w-[1600px] px-3.5 py-4 sm:px-6 sm:py-5 lg:px-8 lg:py-6">
            <Outlet />
          </div>
        </main>

        {/* Mobile fixed bottom tab bar */}
        <nav
          aria-label="主导航"
          className="pb-safe shrink-0 border-t border-base-content/10 bg-base-100/95 backdrop-blur lg:hidden"
        >
          <div className="grid grid-cols-5 px-1.5 pt-1.5 pb-1">
            {MOBILE_PRIMARY_NAV.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                activeOptions={{ exact: item.to === "/" }}
                onClick={() => setMoreOpen(false)}
                className="flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-medium text-base-content/60 transition active:scale-95"
                activeProps={{ className: "text-primary bg-primary/15 font-semibold" }}
              >
                <item.icon className="h-5 w-5" />
                <span>{item.shortLabel ?? item.label}</span>
              </Link>
            ))}
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className={cn(
                "flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-medium transition active:scale-95",
                moreOpen || isMoreActive
                  ? "bg-primary/15 font-semibold text-primary"
                  : "text-base-content/60",
              )}
            >
              <Menu className="h-5 w-5" />
              <span>更多</span>
            </button>
          </div>
        </nav>
      </div>

      {/* Mobile "More" bottom sheet drawer */}
      {moreOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-end bg-neutral/50 backdrop-blur-sm lg:hidden"
          onClick={() => setMoreOpen(false)}
        >
          <div
            className="pb-safe w-full rounded-t-3xl border-t border-base-content/10 bg-base-100 px-5 pt-3 pb-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-base-content/20" />
            <div className="mb-4 flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-base-content">
                  {household?.name ?? "家庭"}
                </p>
                <p className="text-xs text-base-content/55">
                  {user?.display_name ?? user?.username} ·{" "}
                  {user?.role === "owner" ? "管理员" : "成员"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="关闭菜单"
                className="btn btn-ghost btn-circle btn-sm"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              {MOBILE_MORE_NAV.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMoreOpen(false)}
                  className="flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-base-content/10 bg-base-200/70 px-2 py-3.5 text-xs font-medium text-base-content/80 transition active:scale-95"
                  activeProps={{
                    className: "border-primary/30 bg-primary/15 text-primary font-semibold",
                  }}
                >
                  <item.icon className="h-5 w-5" />
                  <span>{item.label}</span>
                </Link>
              ))}
            </div>

            <Button
              variant="danger"
              className="mt-4 h-11 w-full"
              onClick={handleLogout}
              disabled={loggingOut}
            >
              <LogOut className="h-4 w-4" />
              {loggingOut ? "退出中…" : "退出登录"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
