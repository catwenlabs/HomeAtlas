import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Building2,
  Coins,
  Copy,
  Eye,
  EyeOff,
  Landmark,
  Plus,
  Trash2,
  XCircle,
} from "lucide-react";

import {
  formatMoneyDisplay,
  type NodeExecutionResult,
  type Scenario,
  type ScenarioExecutionResult,
} from "../../lib/capital-strategy";
import { cn } from "../../lib/utils";
import { Badge, Button, Card, CardHeader } from "../ui";

interface PathEditorProps {
  scenario: Scenario;
  execution: ScenarioExecutionResult;
  selectedNodeId: string | null;
  locked?: boolean;
  onSelectNode: (nodeId: string) => void;
  onAddNode: (type: "EXCHANGE" | "DEPOSIT") => void;
  onMoveNode: (nodeId: string, direction: "up" | "down") => void;
  onDuplicateNode: (nodeId: string) => void;
  onToggleNode: (nodeId: string, enabled: boolean) => void;
  onDeleteNode: (nodeId: string) => void;
}

function statusBadge(result: NodeExecutionResult) {
  switch (result.status) {
    case "SUCCESS":
      return <Badge tone="green">正常</Badge>;
    case "WARNING":
      return (
        <Badge tone="amber" className="gap-1">
          <AlertTriangle className="h-3 w-3" />
          提醒
        </Badge>
      );
    case "ERROR":
      return (
        <Badge tone="red" className="gap-1">
          <XCircle className="h-3 w-3" />
          错误
        </Badge>
      );
    case "SKIPPED":
      return <Badge tone="slate">已跳过</Badge>;
  }
}

function nodeTypeMeta(type: NodeExecutionResult["nodeType"]) {
  switch (type) {
    case "CAPITAL":
      return { label: "初始本金", tone: "blue" as const, icon: Coins };
    case "EXCHANGE":
      return { label: "货币兑换", tone: "slate" as const, icon: ArrowLeftRight };
    case "DEPOSIT":
      return { label: "定期存款", tone: "green" as const, icon: Landmark };
  }
}

export function PathEditor({
  scenario,
  execution,
  selectedNodeId,
  locked = false,
  onSelectNode,
  onAddNode,
  onMoveNode,
  onDuplicateNode,
  onToggleNode,
  onDeleteNode,
}: PathEditorProps) {
  const resultMap = new Map(execution.nodeResults.map((r) => [r.nodeId, r]));
  const capitalResult = resultMap.get(scenario.capital.id);

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="资金路径流转"
        description={`共 ${scenario.nodes.length + 1} 个节点 · 总周期 ${execution.totalDays} 天（${execution.startDate} → ${execution.valuationDate}）`}
        action={
          locked ? (
            <Badge tone="amber">方案已锁定</Badge>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                className="h-9 px-3 text-xs"
                onClick={() => onAddNode("EXCHANGE")}
              >
                <Plus className="h-3.5 w-3.5" />
                添加换汇
              </Button>
              <Button
                variant="primary"
                className="h-9 px-3 text-xs"
                onClick={() => onAddNode("DEPOSIT")}
              >
                <Plus className="h-3.5 w-3.5" />
                添加定期
              </Button>
            </div>
          )
        }
      />

      <div className="p-4 sm:p-5">
        {/* Pinned Capital Node */}
        {capitalResult ? (
          <NodeFlowCard
            result={capitalResult}
            selected={selectedNodeId === scenario.capital.id}
            onClick={() => onSelectNode(scenario.capital.id)}
            subtitle={`年化资金成本率 ${scenario.capital.annualCostRatePercent || "0"}%（按天 · ${scenario.capital.dayCountConvention === "ACT_360" ? "ACT/360" : "ACT/365"}）`}
          />
        ) : null}

        {/* Sequential Operation Nodes */}
        {scenario.nodes.map((node, index) => {
          const res = resultMap.get(node.id);
          if (!res) return null;

          let subtitle = "";
          if (node.type === "EXCHANGE") {
            subtitle = res.details.rateLabel
              ? `汇率 ${res.details.rateLabel}`
              : `${node.sourceCurrency} → ${node.targetCurrency}`;
          } else {
            subtitle = `年化 ${node.annualRatePercent}% · ${res.durationDays} 天（${res.startDate} → ${res.endDate}）`;
          }

          return (
            <div key={node.id}>
              <div className="flex justify-center py-1.5">
                <div className="flex h-6 w-6 items-center justify-center rounded-full bg-ink/5 text-ink/40">
                  <ArrowDown className="h-3.5 w-3.5" />
                </div>
              </div>
              <NodeFlowCard
                result={res}
                selected={selectedNodeId === node.id}
                onClick={() => onSelectNode(node.id)}
                subtitle={subtitle}
                actions={
                  locked ? undefined : (
                    <div
                      className="flex items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                    <button
                      type="button"
                      title="上移"
                      disabled={index === 0}
                      onClick={() => onMoveNode(node.id, "up")}
                      className="rounded-lg p-1.5 text-ink/45 transition hover:bg-ink/5 hover:text-ink disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title="下移"
                      disabled={index === scenario.nodes.length - 1}
                      onClick={() => onMoveNode(node.id, "down")}
                      className="rounded-lg p-1.5 text-ink/45 transition hover:bg-ink/5 hover:text-ink disabled:opacity-30"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title="复制节点"
                      onClick={() => onDuplicateNode(node.id)}
                      className="rounded-lg p-1.5 text-ink/45 transition hover:bg-ink/5 hover:text-ink"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title={node.enabled ? "停用该节点" : "启用该节点"}
                      onClick={() => onToggleNode(node.id, !node.enabled)}
                      className="rounded-lg p-1.5 text-ink/45 transition hover:bg-ink/5 hover:text-ink"
                    >
                      {node.enabled ? (
                        <Eye className="h-3.5 w-3.5" />
                      ) : (
                        <EyeOff className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      title="删除节点"
                      onClick={() => onDeleteNode(node.id)}
                      className="rounded-lg p-1.5 text-ink/45 transition hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  )
                }
              />
            </div>
          );
        })}

        {scenario.nodes.length === 0 ? (
          <div className="mt-4 rounded-2xl border border-dashed border-ink/15 bg-canvas/50 px-4 py-6 text-center">
            <p className="text-sm font-medium text-ink/70">尚未添加换汇或定期存款节点</p>
            <p className="mt-1 text-xs text-ink/45">
              点击上方「添加换汇」或「添加定期」，系统会自动继承上一步的输出币种与日期。
            </p>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function NodeFlowCard({
  result,
  selected,
  onClick,
  subtitle,
  actions,
}: {
  result: NodeExecutionResult;
  selected: boolean;
  onClick: () => void;
  subtitle: string;
  actions?: React.ReactNode;
}) {
  const meta = nodeTypeMeta(result.nodeType);
  const Icon = meta.icon;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      className={cn(
        "w-full cursor-pointer rounded-2xl border p-4 text-left transition",
        selected
          ? "border-primary-500 bg-primary-50/40 ring-2 ring-primary-500/15"
          : "border-ink/10 bg-base-100 hover:border-ink/25",
        !result.enabled && "opacity-55",
        result.status === "ERROR" && !selected && "border-red-300 bg-red-50/30",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-ink/5 text-ink/70">
              <Icon className="h-3.5 w-3.5" />
            </span>
            <span className="truncate text-sm font-semibold text-ink">
              {result.nodeName || meta.label}
            </span>
            <Badge tone={meta.tone}>{meta.label}</Badge>
            {result.bankName ? (
              <Badge tone="blue" className="gap-1">
                <Building2 className="h-3 w-3" />
                {result.bankName}
              </Badge>
            ) : null}
            {statusBadge(result)}
          </div>
          <p className="mt-1.5 text-xs text-ink/55">{subtitle}</p>
        </div>
        {actions}
      </div>

      {/* Amounts row */}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-ink/6 pt-2.5 text-xs">
        {result.inputs.length > 0 ? (
          <span className="text-ink/55">
            输入：
            <strong className="font-semibold text-ink">
              {result.inputs.map((m) => formatMoneyDisplay(m.amount, m.currency)).join(" + ")}
            </strong>
          </span>
        ) : null}
        {result.outputs.length > 0 ? (
          <span className="text-ink/55">
            {result.nodeType === "CAPITAL"
              ? "本金："
              : result.nodeType === "DEPOSIT"
                ? "到期本息："
                : "输出："}
            <strong className="font-semibold text-primary-700">
              {result.outputs.map((m) => formatMoneyDisplay(m.amount, m.currency)).join(" + ")}
            </strong>
          </span>
        ) : null}
        {result.interest.length > 0 ? (
          <span className="text-emerald-700">
            利息：+
            {result.interest.map((m) => formatMoneyDisplay(m.amount, m.currency)).join(" + ")}
          </span>
        ) : null}
        {result.fees.length > 0 ? (
          <span className="text-amber-700">
            手续费：-
            {result.fees.map((m) => formatMoneyDisplay(m.amount, m.currency)).join(" + ")}
          </span>
        ) : null}
      </div>

      {result.issues.length > 0 ? (
        <div className="mt-2.5 space-y-1">
          {result.issues.map((issue, idx) => (
            <p
              key={`${issue.code}-${idx}`}
              className={cn(
                "rounded-lg px-2.5 py-1.5 text-xs",
                issue.severity === "ERROR"
                  ? "bg-red-50 text-red-700"
                  : "bg-amber-50 text-amber-800",
              )}
            >
              {issue.message}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
