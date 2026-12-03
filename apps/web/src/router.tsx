import {
  Link,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
} from "@tanstack/react-router";

import { AppShell } from "./components/AppShell";
import { Button, Card } from "./components/ui";
import { AccountsPage } from "./pages/AccountsPage";
import { AssetsPage } from "./pages/AssetsPage";
import { CapitalStrategyPage } from "./pages/CapitalStrategyPage";
import { CategoriesPage } from "./pages/CategoriesPage";
import { DashboardPage } from "./pages/DashboardPage";
import { ImportsPage } from "./pages/ImportsPage";
import { LoginPage } from "./pages/LoginPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SetupPage } from "./pages/SetupPage";
import { StatisticsPage } from "./pages/StatisticsPage";
import { TransactionsPage } from "./pages/TransactionsPage";
import { TransfersPage } from "./pages/TransfersPage";
import { useAuth } from "./store/auth";
import { useSetup } from "./store/setup";

const rootRoute = createRootRoute({
  component: () => <Outlet />,
  errorComponent: RouteError,
  notFoundComponent: NotFound,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  beforeLoad: async () => {
    await useSetup.getState().ensure();
    if (useSetup.getState().state === "ready") {
      throw redirect({ to: "/" });
    }
  },
  component: SetupPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  beforeLoad: async () => {
    await useSetup.getState().ensure();
    if (useSetup.getState().state === "required") {
      throw redirect({ to: "/setup" });
    }
    if (useAuth.getState().token) {
      throw redirect({ to: "/" });
    }
  },
  component: LoginPage,
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: AppShell,
  beforeLoad: async () => {
    await useSetup.getState().ensure();
    if (useSetup.getState().state === "required") {
      throw redirect({ to: "/setup" });
    }
    if (!useAuth.getState().token) {
      throw redirect({ to: "/login" });
    }
  },
});

const dashboardRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: DashboardPage,
});

const transactionsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/transactions",
  component: TransactionsPage,
});

const accountsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/accounts",
  component: AccountsPage,
});

const categoriesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/categories",
  component: CategoriesPage,
});

const transfersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/transfers",
  component: TransfersPage,
});

export type AssetsTab = "overview" | "investments" | "loans" | "rates";

const VALID_ASSETS_TABS = new Set<string>(["overview", "investments", "loans", "rates"]);

const assetsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/assets",
  validateSearch: (search: Record<string, unknown>): { tab?: AssetsTab; investment?: string } => {
    const rawTab = typeof search.tab === "string" ? search.tab : undefined;
    const rawInvestment =
      typeof search.investment === "string" && search.investment.trim()
        ? search.investment
        : undefined;
    return {
      tab: rawTab && VALID_ASSETS_TABS.has(rawTab) ? (rawTab as AssetsTab) : undefined,
      investment: rawInvestment,
    };
  },
  component: AssetsPage,
});

const statisticsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/statistics",
  component: StatisticsPage,
});

const capitalStrategyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/capital-strategy",
  component: CapitalStrategyStandaloneOrShell,
});

const importsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/imports",
  component: ImportsPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
  component: SettingsPage,
});

const routeTree = rootRoute.addChildren([
  setupRoute,
  loginRoute,
  capitalStrategyRoute,
  appRoute.addChildren([
    dashboardRoute,
    transactionsRoute,
    accountsRoute,
    categoriesRoute,
    transfersRoute,
    assetsRoute,
    statisticsRoute,
    importsRoute,
    settingsRoute,
  ]),
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

function CapitalStrategyStandaloneOrShell() {
  const token = useAuth((state) => state.token);
  if (token) {
    return (
      <AppShell>
        <CapitalStrategyPage />
      </AppShell>
    );
  }
  return (
    <div className="min-h-screen bg-canvas">
      <header className="border-b border-ink/8 bg-white/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6 lg:px-10">
          <div className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-xl bg-primary-600 text-xs font-semibold text-white">
              HA
            </span>
            <span className="text-sm font-semibold text-ink">HomeAtlas · 资金策略实验室</span>
          </div>
          <Link
            to="/login"
            className="rounded-xl border border-ink/15 bg-white px-3 py-1.5 text-xs font-medium text-ink/70 transition hover:border-primary-400 hover:text-primary-700"
          >
            登录完整版
          </Link>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
        <CapitalStrategyPage />
      </main>
    </div>
  );
}

function RouteError({ error }: { error: unknown }) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <Card className="max-w-md p-6 text-center">
        <h1 className="text-lg font-semibold text-ink">页面加载失败</h1>
        <p className="mt-2 text-sm text-ink/55">{message}</p>
        <Button className="mt-4" onClick={() => window.location.reload()}>
          重新加载
        </Button>
      </Card>
    </div>
  );
}

function NotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <Card className="max-w-md p-6 text-center">
        <h1 className="text-lg font-semibold text-ink">页面不存在</h1>
        <p className="mt-2 text-sm text-ink/55">你访问的地址没有对应的页面。</p>
        <Link
          to="/"
          className="mt-4 inline-flex rounded-xl bg-primary-600 px-4 py-2.5 text-sm font-medium text-white"
        >
          返回总览
        </Link>
      </Card>
    </div>
  );
}
