import {
  Copy,
  Download,
  GitCompare,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  Workflow,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { CompareView } from "../components/capital-strategy/CompareView";
import { NodeInspector } from "../components/capital-strategy/NodeInspector";
import { PathEditor } from "../components/capital-strategy/PathEditor";
import { SettlementSummary } from "../components/capital-strategy/SettlementSummary";
import {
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
import { useQuery } from "@tanstack/react-query";
import { currenciesApi } from "../api/endpoints";
import {
  BUILTIN_CURRENCIES,
  compareScenarios,
  executeScenario,
  makeId,
  type Strategy,
} from "../lib/capital-strategy";
import { cn } from "../lib/utils";
import { useAuth } from "../store/auth";
import { useCapitalStrategyStore } from "../store/capitalStrategy";

type ViewMode = "editor" | "compare";

export function CapitalStrategyPage() {
  const {
    strategies,
    activeStrategyId,
    activeScenarioId,
    selectedNodeId,
    selectStrategy,
    createStrategy,
    updateStrategy,
    deleteStrategy,
    selectScenario,
    createScenario,
    duplicateScenario,
    updateScenario,
    deleteScenario,
    selectNode,
    updateCapital,
    addNode,
    updateNode,
    duplicateNode,
    deleteNode,
    moveNode,
    importStrategies,
    resetToExample,
  } = useCapitalStrategyStore();

  const hasToken = useAuth((state) => Boolean(state.token));
  const currenciesQuery = useQuery({
    queryKey: ["currencies"],
    queryFn: currenciesApi.list,
    select: (page) => page.items,
    enabled: hasToken,
  });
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

  function handleSaveStrategyModal() {
    if (!strategyNameDraft.trim()) return;
    if (strategyModal === "create") {
      createStrategy(strategyNameDraft, strategyDescDraft);
    } else if (strategyModal === "edit") {
      updateStrategy(activeStrategy.id, {
        name: strategyNameDraft.trim(),
        description: strategyDescDraft.trim(),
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
          <div className="flex flex-wrap gap-2">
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
              onClick={() => deleteStrategy(activeStrategy.id)}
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
          {/* Scenario tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {activeStrategy.scenarios.map((sc) => {
                const isActive = sc.id === activeScenario.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => selectScenario(sc.id)}
                    className={cn(
                      "rounded-xl border px-3.5 py-2 text-xs font-medium transition",
                      isActive
                        ? "border-primary-500 bg-primary-600 text-white shadow-sm"
                        : "border-ink/10 bg-white text-ink/70 hover:border-ink/25 hover:text-ink",
                      !sc.enabled && !isActive && "opacity-55",
                    )}
                  >
                    {sc.name}
                    {!sc.enabled ? "（已停用）" : ""}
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
                variant="ghost"
                className="h-8 px-2.5 text-xs"
                onClick={openRenameScenario}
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
                onClick={() =>
                  updateScenario(activeScenario.id, { enabled: !activeScenario.enabled })
                }
              >
                {activeScenario.enabled ? "停用" : "启用"}
              </Button>
              {activeStrategy.scenarios.length > 1 ? (
                <Button
                  variant="ghost"
                  className="h-8 px-2.5 text-xs text-red-600 hover:bg-red-50"
                  onClick={() => deleteScenario(activeScenario.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除
                </Button>
              ) : null}
            </div>
          </div>

          {/* Settlement summary */}
          <SettlementSummary
            scenario={activeScenario}
            execution={execution}
            onUpdateValuation={(patch) => updateScenario(activeScenario.id, patch)}
          />

          {/* Main 2-column workbench: Path Editor + Node Inspector */}
          <div className="grid gap-5 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <PathEditor
                scenario={activeScenario}
                execution={execution}
                selectedNodeId={selectedNodeId}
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
            <Button variant="primary" onClick={handleSaveStrategyModal}>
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
