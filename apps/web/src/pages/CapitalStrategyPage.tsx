import { useQuery } from "@tanstack/react-query";
import {
  Cloud,
  CloudOff,
  Copy,
  Download,
  GitCompare,
  GripVertical,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  Unlock,
  Upload,
  Workflow,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { capitalStrategiesApi, currenciesApi } from "../api/endpoints";
import { CompareView } from "../components/capital-strategy/CompareView";
import { NodeInspector } from "../components/capital-strategy/NodeInspector";
import { PathEditor } from "../components/capital-strategy/PathEditor";
import { SettlementSummary } from "../components/capital-strategy/SettlementSummary";
import {
  Badge,
  Button,
  Card,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  SuccessBanner,
  Textarea,
} from "../components/ui";
import {
  BUILTIN_CURRENCIES,
  compareScenarios,
  createBlankScenario,
  executeScenario,
  makeId,
  todayIso,
  type Scenario,
  type Strategy,
} from "../lib/capital-strategy";
import { cn, errorMessage } from "../lib/utils";
import { useAuth } from "../store/auth";
import { useCapitalStrategyStore } from "../store/capitalStrategy";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function strategySignature(strategy: {
  id: string;
  name: string;
  description?: string | null;
  scenarios: Scenario[];
}): string {
  return JSON.stringify({
    id: strategy.id,
    name: strategy.name,
    description: strategy.description ?? "",
    scenarios: strategy.scenarios,
  });
}

function flushStrategyKeepalive(strategy: Strategy, token: string | null): void {
  if (!token) return;
  const isUuid = UUID_RE.test(strategy.id);
  const url = isUuid
    ? `/api/v1/capital-strategies/${strategy.id}`
    : "/api/v1/capital-strategies";
  const body = JSON.stringify({
    name: strategy.name,
    description: strategy.description ?? "",
    scenarios: strategy.scenarios,
  });
  void fetch(url, {
    method: isUuid ? "PUT" : "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body,
    keepalive: true,
  });
}

type ViewMode = "editor" | "compare";

export function CapitalStrategyPage() {
  const {
    strategies,
    activeStrategyId,
    activeScenarioId,
    selectedNodeId,
    selectStrategy,
    createStrategy,
    addServerStrategy,
    updateStrategy,
    deleteStrategy,
    selectScenario,
    createScenario,
    duplicateScenario,
    updateScenario,
    reorderScenario,
    deleteScenario,
    selectNode,
    updateCapital,
    addNode,
    updateNode,
    duplicateNode,
    deleteNode,
    moveNode,
    importStrategies,
    hydrateFromServer,
    replaceStrategyId,
    resetToExample,
  } = useCapitalStrategyStore();

  const token = useAuth((state) => state.token);
  const hasToken = Boolean(token);
  const [syncState, setSyncState] = useState<"local" | "loading" | "unsaved" | "saving" | "saved" | "error">(
    hasToken ? "loading" : "local",
  );
  const [syncError, setSyncError] = useState<string | null>(null);
  const [isHydrated, setIsHydrated] = useState(!hasToken);
  const [draggingScenarioId, setDraggingScenarioId] = useState<string | null>(null);
  const [dragOverScenarioId, setDragOverScenarioId] = useState<string | null>(null);
  const savedSignaturesRef = useRef<Map<string, string>>(new Map());
  const hydratedOnceRef = useRef(false);

  const currenciesQuery = useQuery({
    queryKey: ["currencies"],
    queryFn: currenciesApi.list,
    select: (page) => page.items,
    enabled: hasToken,
  });

  const serverStrategiesQuery = useQuery({
    queryKey: ["capital-strategies"],
    queryFn: () => capitalStrategiesApi.list(),
    enabled: hasToken,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  // Hydrate store once when server list loads (immune to StrictMode double-effect races).
  useEffect(() => {
    if (!hasToken) {
      setSyncState("local");
      setIsHydrated(true);
      return;
    }
    if (serverStrategiesQuery.isError) {
      setSyncState("error");
      setSyncError(errorMessage(serverStrategiesQuery.error));
      return;
    }
    if (!serverStrategiesQuery.isSuccess || hydratedOnceRef.current) return;

    hydratedOnceRef.current = true;
    const mapped: Strategy[] = serverStrategiesQuery.data.items.map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description ?? "",
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      scenarios: (item.scenarios ?? []) as Scenario[],
    }));

    const sigMap = new Map<string, string>();
    for (const s of mapped) {
      sigMap.set(s.id, strategySignature(s));
    }
    savedSignaturesRef.current = sigMap;

    if (mapped.length > 0) {
      hydrateFromServer(mapped);
      setSyncState("saved");
    } else {
      setSyncState("unsaved");
    }
    setSyncError(null);
    setIsHydrated(true);
  }, [
    hasToken,
    serverStrategiesQuery.isSuccess,
    serverStrategiesQuery.isError,
    serverStrategiesQuery.data,
    serverStrategiesQuery.error,
    hydrateFromServer,
  ]);
  const currencyOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of BUILTIN_CURRENCIES) {
      map.set(c.code, c.name);
    }
    for (const c of currenciesQuery.data ?? []) {
      map.set(c.code, c.name);
    }
    return Array.from(map.entries()).map(([code, name]) => ({ code, name }));
  }, [currenciesQuery.data]);

  const [viewMode, setViewMode] = useState<ViewMode>("editor");
  const [strategyModal, setStrategyModal] = useState<"create" | "edit" | null>(null);
  const [strategyNameDraft, setStrategyNameDraft] = useState("");
  const [strategyDescDraft, setStrategyDescDraft] = useState("");
  const [scenarioRenameOpen, setScenarioRenameOpen] = useState(false);
  const [scenarioNameDraft, setScenarioNameDraft] = useState("");
  const [scenarioNoteDraft, setScenarioNoteDraft] = useState("");
  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeStrategy =
    strategies.find((s) => s.id === activeStrategyId) ?? strategies[0];
  const activeScenario =
    activeStrategy.scenarios.find((sc) => sc.id === activeScenarioId) ??
    activeStrategy.scenarios[0];

  const saveActiveStrategyToServer = useCallback(
    async (strategyToSave: Strategy) => {
      if (!hasToken) return;
      const payload = {
        name: strategyToSave.name,
        description: strategyToSave.description ?? "",
        scenarios: strategyToSave.scenarios,
      };
      setSyncState("saving");
      setSyncError(null);
      try {
        const isServerUuid = UUID_RE.test(strategyToSave.id);
        const saved = isServerUuid
          ? await capitalStrategiesApi.update(strategyToSave.id, payload)
          : await capitalStrategiesApi.create(payload);

        if (!isServerUuid) {
          replaceStrategyId(strategyToSave.id, saved.id);
        }
        savedSignaturesRef.current.set(
          saved.id,
          strategySignature({ id: saved.id, ...payload }),
        );
        setSyncState("saved");
      } catch (err) {
        setSyncState("error");
        setSyncError(errorMessage(err));
      }
    },
    [hasToken, replaceStrategyId],
  );

  const pendingSaveRef = useRef<Strategy | null>(null);
  const saveFnRef = useRef(saveActiveStrategyToServer);
  saveFnRef.current = saveActiveStrategyToServer;
  const tokenRef = useRef(token);
  tokenRef.current = token;

  // Flush pending edits with keepalive on page unload/refresh or route unmount.
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (pendingSaveRef.current) {
        const toFlush = pendingSaveRef.current;
        pendingSaveRef.current = null;
        flushStrategyKeepalive(toFlush, tokenRef.current);
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      if (pendingSaveRef.current) {
        const toFlush = pendingSaveRef.current;
        pendingSaveRef.current = null;
        flushStrategyKeepalive(toFlush, tokenRef.current);
      }
    };
  }, []);

  // Auto-save active strategy to backend: immediate POST for brand-new strategies, 400ms debounce for edits.
  useEffect(() => {
    if (!hasToken || !isHydrated) return;

    // If switching away from another strategy with unsaved edits, flush it immediately.
    if (pendingSaveRef.current && pendingSaveRef.current.id !== activeStrategy.id) {
      const prev = pendingSaveRef.current;
      pendingSaveRef.current = null;
      void saveFnRef.current(prev);
    }

    const signature = strategySignature(activeStrategy);
    if (savedSignaturesRef.current.get(activeStrategy.id) === signature) {
      return;
    }

    if (!UUID_RE.test(activeStrategy.id)) {
      pendingSaveRef.current = null;
      void saveFnRef.current(activeStrategy);
      return;
    }

    pendingSaveRef.current = activeStrategy;
    setSyncState("unsaved");
    const timer = window.setTimeout(() => {
      if (pendingSaveRef.current) {
        const current = pendingSaveRef.current;
        pendingSaveRef.current = null;
        void saveFnRef.current(current);
      }
    }, 400);

    return () => window.clearTimeout(timer);
  }, [hasToken, isHydrated, activeStrategy]);

  const execution = useMemo(
    () => executeScenario(activeScenario),
    [activeScenario],
  );
  const comparison = useMemo(
    () => compareScenarios(activeStrategy),
    [activeStrategy],
  );

  function openCreateStrategy() {
    setStrategyNameDraft("");
    setStrategyDescDraft("");
    setStrategyModal("create");
  }

  function openEditStrategy() {
    setStrategyNameDraft(activeStrategy.name);
    setStrategyDescDraft(activeStrategy.description ?? "");
    setStrategyModal("edit");
  }

  async function handleSaveStrategyModal() {
    const trimmedName = strategyNameDraft.trim();
    const trimmedDesc = strategyDescDraft.trim();
    if (!trimmedName) return;

    if (strategyModal === "create") {
      if (hasToken) {
        setSyncState("saving");
        setSyncError(null);
        try {
          const initialScenario = createBlankScenario("方案 A", todayIso());
          const saved = await capitalStrategiesApi.create({
            name: trimmedName,
            description: trimmedDesc,
            scenarios: [initialScenario],
          });
          const created: Strategy = {
            id: saved.id,
            name: saved.name,
            description: saved.description ?? "",
            createdAt: saved.created_at,
            updatedAt: saved.updated_at,
            scenarios: (saved.scenarios ?? []) as Scenario[],
          };
          savedSignaturesRef.current.set(created.id, strategySignature(created));
          addServerStrategy(created);
          setSyncState("saved");
        } catch (err) {
          setSyncState("error");
          setSyncError(errorMessage(err));
          return;
        }
      } else {
        createStrategy(trimmedName, trimmedDesc);
      }
    } else if (strategyModal === "edit") {
      updateStrategy(activeStrategy.id, {
        name: trimmedName,
        description: trimmedDesc,
      });
    }
    setStrategyModal(null);
  }

  function openRenameScenario() {
    setScenarioNameDraft(activeScenario.name);
    setScenarioNoteDraft(activeScenario.note ?? "");
    setScenarioRenameOpen(true);
  }

  function handleSaveScenarioRename() {
    if (!scenarioNameDraft.trim()) return;
    updateScenario(activeScenario.id, {
      name: scenarioNameDraft.trim(),
      note: scenarioNoteDraft.trim(),
    });
    setScenarioRenameOpen(false);
  }

  function handleExportJson() {
    const payload = JSON.stringify({ version: 1, strategies }, null, 2);
    const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `homeatlas-capital-strategies-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setBanner({ type: "success", text: `已导出 ${strategies.length} 个策略到 JSON 文件。` });
  }

  async function handleImportJson(file: File | null) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { strategies?: Strategy[] } | Strategy[];
      const list = Array.isArray(parsed) ? parsed : parsed?.strategies;
      if (!Array.isArray(list) || list.length === 0) {
        throw new Error("JSON 文件中未找到有效的策略列表。");
      }
      const normalized: Strategy[] = list.map((s) => ({
        ...s,
        id: makeId("str"),
        scenarios: (s.scenarios ?? []).map((sc) => ({
          ...sc,
          id: makeId("scn"),
          capital: { ...sc.capital, id: makeId("cap") },
          nodes: (sc.nodes ?? []).map((n) => ({ ...n, id: makeId("node") })),
        })),
      }));
      importStrategies(normalized);
      setBanner({ type: "success", text: `已导入 ${normalized.length} 个策略。` });
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "导入失败，请检查 JSON 文件格式。",
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Capital Strategy Lab · 纯前端模拟"
        title="资金策略实验室"
        description="自由编排多跳换汇与串联定期存款路径，按天计算年化资金成本，多方案并排对比。"
        action={
          <div className="flex flex-wrap items-center gap-2">
            {syncState === "local" ? (
              <Badge tone="slate" className="gap-1">
                <CloudOff className="h-3 w-3" />
                本地存储
              </Badge>
            ) : syncState === "loading" ? (
              <Badge tone="slate" className="gap-1">
                <Cloud className="h-3 w-3" />
                加载中…
              </Badge>
            ) : syncState === "saving" ? (
              <Badge tone="blue" className="gap-1">
                <Cloud className="h-3 w-3" />
                保存中…
              </Badge>
            ) : syncState === "unsaved" ? (
              <Badge tone="amber" className="gap-1">
                <Cloud className="h-3 w-3" />
                待同步
              </Badge>
            ) : syncState === "error" ? (
              <Button
                variant="danger"
                className="h-8 px-3 text-xs"
                onClick={() => void saveActiveStrategyToServer(activeStrategy)}
              >
                <CloudOff className="h-3.5 w-3.5" />
                保存失败 · 点此重试
              </Button>
            ) : (
              <Badge tone="green" className="gap-1">
                <Cloud className="h-3 w-3" />
                已自动保存
              </Badge>
            )}
            <Button variant="outline" className="h-9 px-3 text-xs" onClick={handleExportJson}>
              <Download className="h-3.5 w-3.5" />
              导出 JSON
            </Button>
            <Button
              variant="outline"
              className="h-9 px-3 text-xs"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="h-3.5 w-3.5" />
              导入 JSON
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => void handleImportJson(e.target.files?.[0] ?? null)}
            />
            <Button variant="primary" className="h-9 px-3 text-xs" onClick={openCreateStrategy}>
              <Plus className="h-3.5 w-3.5" />
              新建策略
            </Button>
          </div>
        }
      />

      {syncError ? <ErrorBanner message={`云端保存失败：${syncError}`} /> : null}
      {banner ? (
        banner.type === "success" ? (
          <SuccessBanner message={banner.text} />
        ) : (
          <ErrorBanner message={banner.text} />
        )
      ) : null}

      {/* Strategy selector & view switch bar */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              className="h-10 min-w-64 font-medium"
              value={activeStrategy.id}
              onChange={(e) => selectStrategy(e.target.value)}
            >
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}（{s.scenarios.length} 方案）
                </option>
              ))}
            </Select>
            <Button
              variant="ghost"
              className="h-9 px-2.5 text-xs"
              onClick={openEditStrategy}
              title="编辑策略信息"
            >
              <Pencil className="h-3.5 w-3.5" />
              编辑
            </Button>
            <Button
              variant="ghost"
              className="h-9 px-2.5 text-xs text-red-600 hover:bg-red-50 hover:text-red-700"
              onClick={() => {
                const targetId = activeStrategy.id;
                deleteStrategy(targetId);
                if (hasToken && UUID_RE.test(targetId)) {
                  void capitalStrategiesApi.remove(targetId).catch(() => {});
                }
              }}
              title="删除当前策略"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除
            </Button>
            <Button
              variant="ghost"
              className="h-9 px-2.5 text-xs"
              onClick={() => {
                resetToExample();
                setBanner({ type: "success", text: "已重置为内置示例策略。" });
              }}
              title="重置示例数据"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重置示例
            </Button>
          </div>

          <div className="flex rounded-xl border border-ink/10 bg-canvas/70 p-1">
            <button
              type="button"
              onClick={() => setViewMode("editor")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition",
                viewMode === "editor"
                  ? "bg-white text-primary-800 shadow-sm"
                  : "text-ink/60 hover:text-ink",
              )}
            >
              <Workflow className="h-3.5 w-3.5" />
              路径编辑
            </button>
            <button
              type="button"
              onClick={() => setViewMode("compare")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition",
                viewMode === "compare"
                  ? "bg-white text-primary-800 shadow-sm"
                  : "text-ink/60 hover:text-ink",
              )}
            >
              <GitCompare className="h-3.5 w-3.5" />
              多方案对比 ({activeStrategy.scenarios.length})
            </button>
          </div>
        </div>

        {activeStrategy.description ? (
          <p className="mt-2.5 text-xs text-ink/55">{activeStrategy.description}</p>
        ) : null}
      </Card>

      {viewMode === "compare" ? (
        <CompareView
          comparison={comparison}
          onSelectScenario={(scenarioId) => {
            selectScenario(scenarioId);
            setViewMode("editor");
          }}
        />
      ) : (
        <>
          {/* Scenario tabs (drag-and-drop reorderable) */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {activeStrategy.scenarios.map((sc) => {
                const isActive = sc.id === activeScenario.id;
                const isDragging = draggingScenarioId === sc.id;
                const isDragOver =
                  dragOverScenarioId === sc.id && draggingScenarioId !== sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    draggable
                    onDragStart={(e) => {
                      setDraggingScenarioId(sc.id);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", sc.id);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dragOverScenarioId !== sc.id) {
                        setDragOverScenarioId(sc.id);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverScenarioId === sc.id) {
                        setDragOverScenarioId(null);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const sourceId =
                        draggingScenarioId || e.dataTransfer.getData("text/plain");
                      if (sourceId && sourceId !== sc.id) {
                        reorderScenario(sourceId, sc.id);
                      }
                      setDraggingScenarioId(null);
                      setDragOverScenarioId(null);
                    }}
                    onDragEnd={() => {
                      setDraggingScenarioId(null);
                      setDragOverScenarioId(null);
                    }}
                    onClick={() => selectScenario(sc.id)}
                    title="按住拖动可调整方案顺序"
                    className={cn(
                      "inline-flex cursor-grab items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition active:cursor-grabbing",
                      isActive
                        ? "border-primary-500 bg-primary-600 text-white shadow-sm"
                        : "border-ink/10 bg-white text-ink/70 hover:border-ink/25 hover:text-ink",
                      !sc.enabled && !isActive && "opacity-55",
                      isDragging && "opacity-45",
                      isDragOver && "ring-2 ring-primary-400 ring-offset-1",
                    )}
                  >
                    <GripVertical
                      className={cn(
                        "h-3.5 w-3.5 shrink-0",
                        isActive ? "text-white/70" : "text-ink/35",
                      )}
                    />
                    {sc.locked ? (
                      <Lock
                        className={cn(
                          "h-3 w-3 shrink-0",
                          isActive ? "text-amber-200" : "text-amber-600",
                        )}
                      />
                    ) : null}
                    <span>
                      {sc.name}
                      {!sc.enabled ? "（已停用）" : ""}
                    </span>
                  </button>
                );
              })}
              <Button
                variant="outline"
                className="h-9 px-3 text-xs"
                onClick={() => createScenario()}
              >
                <Plus className="h-3.5 w-3.5" />
                新建方案
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant={activeScenario.locked ? "secondary" : "ghost"}
                className="h-8 px-2.5 text-xs"
                onClick={() =>
                  updateScenario(activeScenario.id, { locked: !activeScenario.locked })
                }
                title={activeScenario.locked ? "点击解锁方案" : "锁定方案以防误改或误删"}
              >
                {activeScenario.locked ? (
                  <>
                    <Unlock className="h-3.5 w-3.5" />
                    解锁
                  </>
                ) : (
                  <>
                    <Lock className="h-3.5 w-3.5" />
                    锁定
                  </>
                )}
              </Button>
              <Button
                variant="ghost"
                className="h-8 px-2.5 text-xs"
                disabled={Boolean(activeScenario.locked)}
                onClick={openRenameScenario}
                title={activeScenario.locked ? "方案已锁定，请先解锁" : undefined}
              >
                <Pencil className="h-3.5 w-3.5" />
                改名
              </Button>
              <Button
                variant="ghost"
                className="h-8 px-2.5 text-xs"
                onClick={() => duplicateScenario(activeScenario.id)}
              >
                <Copy className="h-3.5 w-3.5" />
                复制方案
              </Button>
              <Button
                variant="ghost"
                className="h-8 px-2.5 text-xs"
                disabled={Boolean(activeScenario.locked)}
                onClick={() =>
                  updateScenario(activeScenario.id, { enabled: !activeScenario.enabled })
                }
                title={activeScenario.locked ? "方案已锁定，请先解锁" : undefined}
              >
                {activeScenario.enabled ? "停用" : "启用"}
              </Button>
              {activeStrategy.scenarios.length > 1 ? (
                <Button
                  variant="ghost"
                  className="h-8 px-2.5 text-xs text-red-600 hover:bg-red-50"
                  disabled={Boolean(activeScenario.locked)}
                  onClick={() => deleteScenario(activeScenario.id)}
                  title={activeScenario.locked ? "方案已锁定，无法删除" : undefined}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除
                </Button>
              ) : null}
            </div>
          </div>

          {activeScenario.locked ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-2.5 text-xs text-amber-900">
              <span className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                当前方案已锁定，无法编辑或删除。如需基于它继续实验，可点「复制方案」生成未锁定副本，或点击「解锁」。
              </span>
            </div>
          ) : null}

          {/* Settlement summary */}
          <SettlementSummary
            scenario={activeScenario}
            execution={execution}
            locked={Boolean(activeScenario.locked)}
            onUpdateValuation={(patch) => updateScenario(activeScenario.id, patch)}
          />

          {/* Main 2-column workbench: Path Editor + Node Inspector */}
          <div className="grid gap-5 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <PathEditor
                scenario={activeScenario}
                execution={execution}
                selectedNodeId={selectedNodeId}
                locked={Boolean(activeScenario.locked)}
                onSelectNode={selectNode}
                onAddNode={addNode}
                onMoveNode={moveNode}
                onDuplicateNode={duplicateNode}
                onToggleNode={(nodeId, enabled) => updateNode(nodeId, { enabled })}
                onDeleteNode={deleteNode}
              />
            </div>
            <div className="lg:col-span-5">
              <div className="lg:sticky lg:top-6">
                <NodeInspector
                  scenario={activeScenario}
                  execution={execution}
                  selectedNodeId={selectedNodeId}
                  locked={Boolean(activeScenario.locked)}
                  currencyOptions={currencyOptions}
                  onUpdateCapital={updateCapital}
                  onUpdateNode={updateNode}
                />
              </div>
            </div>
          </div>
        </>
      )}

      {/* Strategy Create / Edit Modal */}
      <Modal
        open={strategyModal !== null}
        title={strategyModal === "create" ? "新建资金策略" : "编辑策略信息"}
        onClose={() => setStrategyModal(null)}
      >
        <div className="space-y-4">
          <Field label="策略名称">
            <Input
              value={strategyNameDraft}
              onChange={(e) => setStrategyNameDraft(e.target.value)}
              placeholder="例如：10 万元跨境换汇存美元"
            />
          </Field>
          <Field label="策略说明">
            <Textarea
              value={strategyDescDraft}
              onChange={(e) => setStrategyDescDraft(e.target.value)}
              placeholder="可选：记录研究目标或假设背景"
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setStrategyModal(null)}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void handleSaveStrategyModal()}>
              保存
            </Button>
          </div>
        </div>
      </Modal>

      {/* Scenario Rename Modal */}
      <Modal
        open={scenarioRenameOpen}
        title="修改方案信息"
        onClose={() => setScenarioRenameOpen(false)}
      >
        <div className="space-y-4">
          <Field label="方案名称">
            <Input
              value={scenarioNameDraft}
              onChange={(e) => setScenarioNameDraft(e.target.value)}
              placeholder="例如：方案 A · 跨境支付通"
            />
          </Field>
          <Field label="方案备注">
            <Textarea
              value={scenarioNoteDraft}
              onChange={(e) => setScenarioNoteDraft(e.target.value)}
              placeholder="可选：备注渠道、利率差异等"
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setScenarioRenameOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={handleSaveScenarioRename}>
              保存
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
