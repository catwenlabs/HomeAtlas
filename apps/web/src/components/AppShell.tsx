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
      <aside className="hidden h-full w-64 shrink-0 flex-col border-r border-ink/8 bg-white/75 backdrop-blur lg:flex">
        <div className="flex h-14 shrink-0 items-center border-b border-ink/8 px-5">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary-600 text-xs font-semibold text-white">
              HA
            </span>
            <span className="leading-tight">
              <span className="block text-sm font-semibold tracking-tight text-ink">HomeAtlas</span>
              <span className="block text-[11px] text-ink/45">家庭财务全景</span>
            </span>
          </Link>
        </div>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-4">
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              activeOptions={{ exact: item.to === "/" }}
              className="flex shrink-0 items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-ink/60 transition hover:bg-ink/5 hover:text-ink"
              activeProps={{ className: "bg-primary-50 text-primary-800 font-medium" }}
            >
              <item.icon className="h-4 w-4 shrink-0" />
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="shrink-0 border-t border-ink/8 p-3">
          <div className="rounded-2xl border border-ink/8 bg-canvas/60 p-3">
            <p className="truncate text-sm font-medium text-ink">{household?.name ?? "家庭"}</p>
            <p className="mt-0.5 text-xs text-ink/45">
              {user?.display_name ?? user?.username} · {user?.role === "owner" ? "管理员" : "成员"}
            </p>
            <Button
              variant="ghost"
              className="mt-2 h-9 w-full justify-start px-2 text-xs"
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
        <header className="hidden h-14 shrink-0 items-center justify-between border-b border-ink/8 bg-white/70 px-8 backdrop-blur lg:flex">
          <div className="flex items-center gap-2.5 text-sm font-semibold text-ink">
            <CurrentIcon className="h-4 w-4 text-primary-600" />
            <span>{currentNav.label}</span>
          </div>
          <div className="flex items-center gap-3 text-xs text-ink/55">
            <span>{household?.name ?? "家庭"}</span>
            <span className="text-ink/20">·</span>
            <span>{user?.display_name ?? user?.username}</span>
          </div>
        </header>

        {/* Mobile compact top bar */}
        <header className="pt-safe shrink-0 border-b border-ink/8 bg-white/85 backdrop-blur lg:hidden">
          <div className="flex h-13 items-center justify-between px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <Link
                to="/"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary-600 text-xs font-semibold text-white shadow-sm"
              >
                HA
              </Link>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink">{currentNav.label}</p>
                <p className="truncate text-[11px] text-ink/45">
                  {household?.name ?? "HomeAtlas"}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              aria-label="打开更多菜单"
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-ink/10 bg-white px-3 text-xs font-medium text-ink/70 active:scale-95"
            >
              <span className="max-w-20 truncate">{user?.display_name ?? user?.username}</span>
              <Menu className="h-4 w-4 shrink-0 text-ink/50" />
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-x-hidden overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl px-3.5 py-4 sm:px-6 sm:py-6 lg:px-10 lg:py-8">
            <Outlet />
          </div>
        </main>

        {/* Mobile fixed bottom tab bar */}
        <nav
          aria-label="主导航"
          className="pb-safe shrink-0 border-t border-ink/10 bg-white/95 backdrop-blur lg:hidden"
        >
          <div className="grid grid-cols-5 px-1.5 pt-1.5 pb-1">
            {MOBILE_PRIMARY_NAV.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                activeOptions={{ exact: item.to === "/" }}
                onClick={() => setMoreOpen(false)}
                className="flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-medium text-ink/55 transition active:scale-95"
                activeProps={{ className: "text-primary-700 bg-primary-50/80 font-semibold" }}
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
                  ? "bg-primary-50/80 font-semibold text-primary-700"
                  : "text-ink/55",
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
          className="fixed inset-0 z-50 flex items-end bg-ink/35 backdrop-blur-sm lg:hidden"
          onClick={() => setMoreOpen(false)}
        >
          <div
            className="pb-safe w-full rounded-t-3xl border-t border-ink/10 bg-white px-5 pt-3 pb-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-ink/15" />
            <div className="mb-4 flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-ink">{household?.name ?? "家庭"}</p>
                <p className="text-xs text-ink/50">
                  {user?.display_name ?? user?.username} ·{" "}
                  {user?.role === "owner" ? "管理员" : "成员"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="关闭菜单"
                className="grid h-9 w-9 place-items-center rounded-full bg-ink/5 text-ink/60"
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
                  className="flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-ink/8 bg-canvas/60 px-2 py-3.5 text-xs font-medium text-ink/75 transition active:scale-95"
                  activeProps={{
                    className:
                      "border-primary-200 bg-primary-50 text-primary-800 font-semibold",
                  }}
                >
                  <item.icon className="h-5 w-5" />
                  <span>{item.label}</span>
                </Link>
              ))}
            </div>

            <Button
              variant="outline"
              className="mt-4 h-11 w-full text-red-600 hover:border-red-200 hover:text-red-700"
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
