import { Check, Copy, Download, Eye, SlidersHorizontal, Trophy, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  buildCompareShareFilename,
  COMPACT_VISIBLE_COMPARE_COLUMNS,
  COMPARE_COLUMNS,
  copyCompareShareImage,
  copyPngBlob,
  Decimal,
  DEFAULT_VISIBLE_COMPARE_COLUMNS,
  exportCompareSharePng,
  formatMoneyDisplay,
  formatScenarioPath,
  triggerPngBlobDownload,
  type CompareColumnKey,
  type Scenario,
  type StrategyComparisonResult,
} from "../../lib/capital-strategy";
import { cn } from "../../lib/utils";
import { Badge, Button, Card, CardHeader } from "../ui";

interface CompareViewProps {
  strategyName: string;
  strategyDescription?: string;
  scenarios: Scenario[];
  comparison: StrategyComparisonResult;
  onSelectScenario: (scenarioId: string) => void;
}

export function CompareView({
  strategyName,
  strategyDescription,
  scenarios,
  comparison,
  onSelectScenario,
}: CompareViewProps) {
  const [visibleColumns, setVisibleColumns] = useState<CompareColumnKey[]>(
    DEFAULT_VISIBLE_COMPARE_COLUMNS,
  );
  const [includeChart, setIncludeChart] = useState(true);
  const [showColumnBar, setShowColumnBar] = useState(false);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewBlob, setPreviewBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [downloadDone, setDownloadDone] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied">("idle");
  const [shareHint, setShareHint] = useState<string | null>(null);

  const scenarioMap = useMemo(
    () => new Map(scenarios.map((sc) => [sc.id, sc])),
    [scenarios],
  );

  const availableColumns = useMemo(
    () => COMPARE_COLUMNS.filter((col) => !col.comparableOnly || comparison.comparable),
    [comparison.comparable],
  );

  const visibleSet = useMemo(() => new Set<CompareColumnKey>(visibleColumns), [visibleColumns]);

  const activeColumns = useMemo(
    () => availableColumns.filter((col) => visibleSet.has(col.key)),
    [availableColumns, visibleSet],
  );

  const chartData = useMemo(
    () =>
      comparison.comparable && comparison.comparableCurrency
        ? comparison.items
            .filter((item) => item.rank !== null)
            .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))
            .map((item) => {
              const value =
                comparison.comparableMetric === "NET_PROFIT" &&
                item.result.sameCurrencyOutcome
                  ? Number(item.result.sameCurrencyOutcome.netProfit)
                  : Number(
                      item.result.finalBalances.find(
                        (b) => b.currency === comparison.comparableCurrency,
                      )?.total ?? 0,
                    );
              return {
                name: item.scenarioName,
                value,
              };
            })
        : [],
    [comparison],
  );

  const hasChartData = chartData.length >= 2 && Boolean(comparison.comparableCurrency);

  // Render or re-render preview PNG whenever preview is open or options change
  useEffect(() => {
    if (!previewOpen) return;
    let cancelled = false;
    let createdUrl: string | null = null;
    setPreviewLoading(true);
    setShareHint(null);

    exportCompareSharePng({
      strategyName,
      strategyDescription,
      comparison,
      scenarios,
      visibleColumns,
      includeChart,
    })
      .then((blob) => {
        if (cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setPreviewBlob(blob);
        setPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return createdUrl;
        });
      })
      .catch(() => {
        if (!cancelled) {
          setShareHint("生成预览图失败，请稍后重试");
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    previewOpen,
    strategyName,
    strategyDescription,
    comparison,
    scenarios,
    visibleColumns,
    includeChart,
  ]);

  // Clean up object URL on unmount
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  useEffect(() => {
    if (!previewOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPreviewOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewOpen]);

  function toggleColumn(key: CompareColumnKey) {
    const meta = COMPARE_COLUMNS.find((c) => c.key === key);
    if (meta?.required) return;
    setVisibleColumns((prev) => {
      if (prev.includes(key)) {
        const next = prev.filter((k) => k !== key);
        return next.length > 0 ? next : prev;
      }
      const nextSet = new Set([...prev, key]);
      return COMPARE_COLUMNS.map((c) => c.key).filter((k) => nextSet.has(k));
    });
  }

  function closePreview() {
    setPreviewOpen(false);
    setDownloadDone(false);
  }

  function handleDownloadFromPreview() {
    if (!previewBlob) return;
    triggerPngBlobDownload(previewBlob, buildCompareShareFilename(strategyName));
    setDownloadDone(true);
    setTimeout(() => setDownloadDone(false), 2000);
  }

  async function handleCopyImage() {
    if (copyState === "copying") return;
    setShareHint(null);
    setCopyState("copying");
    try {
      const copied =
        previewOpen && previewBlob
          ? await copyPngBlob(previewBlob)
          : await copyCompareShareImage({
              strategyName,
              strategyDescription,
              comparison,
              scenarios,
              visibleColumns,
              includeChart,
            });
      if (copied) {
        setCopyState("copied");
        setTimeout(() => setCopyState("idle"), 2000);
      } else {
        setCopyState("idle");
        setShareHint("当前浏览器不支持直接复制图片，请点击「下载 PNG」");
      }
    } catch {
      setCopyState("idle");
      setShareHint("复制图片失败，可点击「下载 PNG」保存");
    }
  }

  function renderColumnSelector(showChartToggle: boolean) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-medium text-ink/55">显示列：</span>
        {availableColumns.map((col) => {
          const checked = visibleSet.has(col.key);
          return (
            <button
              key={col.key}
              type="button"
              disabled={col.required}
              onClick={() => toggleColumn(col.key)}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition",
                checked
                  ? "border-primary-300 bg-primary-50 font-medium text-primary-800"
                  : "border-ink/12 bg-base-100 text-ink/50 hover:border-ink/25 hover:text-ink/80",
                col.required && "cursor-default opacity-80",
              )}
              title={col.required ? "「方案」列固定显示" : undefined}
            >
              {checked ? <Check className="h-3 w-3" /> : null}
              {col.label}
            </button>
          );
        })}
        {showChartToggle && hasChartData ? (
          <button
            type="button"
            onClick={() => setIncludeChart((v) => !v)}
            className={cn(
              "ml-1 inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition",
              includeChart
                ? "border-emerald-300 bg-emerald-50 font-medium text-emerald-800"
                : "border-ink/12 bg-base-100 text-ink/50 hover:border-ink/25 hover:text-ink/80",
            )}
          >
            {includeChart ? <Check className="h-3 w-3" /> : null}
            附带对比图
          </button>
        ) : null}
        <span className="mx-1 text-ink/15">|</span>
        <button
          type="button"
          onClick={() => setVisibleColumns(DEFAULT_VISIBLE_COMPARE_COLUMNS)}
          className="text-xs font-medium text-primary-700 hover:underline"
        >
          全部
        </button>
        <button
          type="button"
          onClick={() => setVisibleColumns(COMPACT_VISIBLE_COMPARE_COLUMNS)}
          className="text-xs font-medium text-ink/60 hover:text-ink hover:underline"
        >
          精简
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title="多方案并排对比"
          description={
            comparison.comparable
              ? `对比指标：${
                  comparison.comparableMetric === "NET_PROFIT" ? "同币种净收益" : "最终资金"
                }（${comparison.comparableCurrency}）`
              : comparison.reason
          }
          action={
            <div className="flex flex-wrap items-center gap-2">
              {shareHint && !previewOpen ? (
                <span className="text-xs text-ink/55">{shareHint}</span>
              ) : null}
              <Button
                variant={showColumnBar ? "secondary" : "ghost"}
                className="h-9 px-3 py-1.5 text-xs"
                onClick={() => setShowColumnBar((v) => !v)}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                显示列 ({activeColumns.length}/{availableColumns.length})
              </Button>
              <Button
                variant="secondary"
                className="h-9 px-3 py-1.5 text-xs"
                disabled={comparison.items.length === 0 || copyState === "copying"}
                onClick={handleCopyImage}
              >
                {copyState === "copied" ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-primary-600" />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    {copyState === "copying" ? "复制中..." : "复制图片"}
                  </>
                )}
              </Button>
              <Button
                variant="primary"
                className="h-9 px-3 py-1.5 text-xs"
                disabled={comparison.items.length === 0}
                onClick={() => setPreviewOpen(true)}
              >
                <Eye className="h-3.5 w-3.5" />
                生成分享图
              </Button>
            </div>
          }
        />
        {showColumnBar ? (
          <div className="border-b border-ink/8 bg-canvas/40 px-5 py-3">
            {renderColumnSelector(false)}
          </div>
        ) : null}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead>
              <tr className="border-b border-ink/8 bg-canvas/50 text-xs font-semibold text-ink/55">
                {activeColumns.map((col) => (
                  <th
                    key={col.key}
                    className={cn(
                      "whitespace-nowrap px-4 py-3",
                      col.key === "rank" && "min-w-28",
                      col.key === "path" && "min-w-52",
                    )}
                  >
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/6">
              {comparison.items.map((item) => {
                const res = item.result;
                const scenario = scenarioMap.get(item.scenarioId);
                return (
                  <tr
                    key={item.scenarioId}
                    onClick={() => onSelectScenario(item.scenarioId)}
                    className="cursor-pointer transition hover:bg-primary-50/35"
                  >
                    {visibleSet.has("rank") ? (
                      <td className="min-w-28 whitespace-nowrap px-4 py-3">
                        {item.rank === 1 ? (
                          <Badge tone="green" className="gap-1 whitespace-nowrap">
                            <Trophy className="h-3 w-3 shrink-0" />
                            #1 最优
                          </Badge>
                        ) : item.rank ? (
                          <Badge tone="slate" className="whitespace-nowrap">
                            #{item.rank}
                          </Badge>
                        ) : !item.enabled ? (
                          <Badge tone="slate" className="whitespace-nowrap">
                            已停用
                          </Badge>
                        ) : res.status === "ERROR" ? (
                          <Badge tone="red" className="whitespace-nowrap">
                            有错误
                          </Badge>
                        ) : (
                          <span className="text-xs text-ink/40">—</span>
                        )}
                      </td>
                    ) : null}
                    {visibleSet.has("name") ? (
                      <td className="px-4 py-3 font-medium text-ink">{item.scenarioName}</td>
                    ) : null}
                    {visibleSet.has("path") ? (
                      <td className="max-w-xs px-4 py-3 text-xs leading-relaxed text-ink/65">
                        {formatScenarioPath(scenario)}
                      </td>
                    ) : null}
                    {visibleSet.has("capital") ? (
                      <td className="whitespace-nowrap px-4 py-3 text-ink/75">
                        {formatMoneyDisplay(
                          res.initialCapital.amount,
                          res.initialCapital.currency,
                        )}
                      </td>
                    ) : null}
                    {visibleSet.has("days") ? (
                      <td className="whitespace-nowrap px-4 py-3 text-ink/75">{res.totalDays} 天</td>
                    ) : null}
                    {visibleSet.has("final") ? (
                      <td className="whitespace-nowrap px-4 py-3 font-semibold text-ink">
                        {res.finalBalances.length > 0
                          ? res.finalBalances
                              .map((b) => formatMoneyDisplay(b.total, b.currency))
                              .join(" / ")
                          : "—"}
                      </td>
                    ) : null}
                    {visibleSet.has("interest") ? (
                      <td className="whitespace-nowrap px-4 py-3 text-emerald-700">
                        {res.totalInterest.length > 0
                          ? res.totalInterest
                              .map((m) => `+${formatMoneyDisplay(m.amount, m.currency)}`)
                              .join(" / ")
                          : "0"}
                      </td>
                    ) : null}
                    {visibleSet.has("fees") ? (
                      <td className="whitespace-nowrap px-4 py-3 text-amber-700">
                        {res.totalFees.length > 0
                          ? res.totalFees
                              .map((m) => `-${formatMoneyDisplay(m.amount, m.currency)}`)
                              .join(" / ")
                          : "0"}
                      </td>
                    ) : null}
                    {visibleSet.has("cost") ? (
                      <td className="whitespace-nowrap px-4 py-3 text-ink/75">
                        {formatMoneyDisplay(res.capitalCost.amount, res.capitalCost.currency)}
                      </td>
                    ) : null}
                    {visibleSet.has("outcome") ? (
                      <td className="whitespace-nowrap px-4 py-3 text-xs">
                        {res.sameCurrencyOutcome ? (
                          <span
                            className={
                              new Decimal(res.sameCurrencyOutcome.netProfit).gte(0)
                                ? "font-semibold text-emerald-700"
                                : "font-semibold text-red-600"
                            }
                          >
                            净收益{" "}
                            {formatMoneyDisplay(
                              res.sameCurrencyOutcome.netProfit,
                              res.sameCurrencyOutcome.currency,
                            )}
                          </span>
                        ) : res.breakEvenRate ? (
                          <span className="text-ink/75">
                            保本 1 {res.breakEvenRate.targetCurrency} ={" "}
                            <strong>{res.breakEvenRate.rate}</strong>{" "}
                            {res.breakEvenRate.capitalCurrency}
                          </span>
                        ) : (
                          <span className="text-ink/40">—</span>
                        )}
                      </td>
                    ) : null}
                    {comparison.comparable && visibleSet.has("diff") ? (
                      <td className="whitespace-nowrap px-4 py-3 text-xs">
                        {item.diffFromBest && comparison.comparableCurrency ? (
                          new Decimal(item.diffFromBest).eq(0) ? (
                            <span className="font-medium text-primary-700">基准</span>
                          ) : (
                            <span className="text-red-600">
                              {formatMoneyDisplay(
                                item.diffFromBest,
                                comparison.comparableCurrency,
                              )}
                            </span>
                          )
                        ) : (
                          "—"
                        )}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {hasChartData && comparison.comparableCurrency ? (
        <Card>
          <CardHeader
            title={
              comparison.comparableMetric === "NET_PROFIT"
                ? `净收益对比图（${comparison.comparableCurrency}）`
                : `最终资金对比图（${comparison.comparableCurrency}）`
            }
          />
          <div className="h-64 p-5">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 8, right: 16, left: 8, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(15,23,42,0.08)" />
                <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 12 }} domain={["auto", "auto"]} />
                <Tooltip
                  formatter={(val) =>
                    `${Number(val).toLocaleString("zh-CN", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })} ${comparison.comparableCurrency}`
                  }
                />
                <Bar dataKey="value" fill="#0f766e" radius={[8, 8, 0, 0]} maxBarSize={56} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      ) : null}

      {previewOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-sm sm:p-6"
          onClick={closePreview}
        >
          <div
            className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-ink/10 bg-base-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/8 px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-ink">分享图预览</h2>
                <p className="text-xs text-ink/55">
                  勾选下方列可实时调整分享图内容，支持直接复制或下载 2x 高清 PNG
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {shareHint ? (
                  <span className="text-xs text-ink/55">{shareHint}</span>
                ) : null}
                <Button
                  variant="secondary"
                  className="h-9 px-3 py-1.5 text-xs"
                  disabled={!previewBlob || previewLoading || copyState === "copying"}
                  onClick={handleCopyImage}
                >
                  {copyState === "copied" ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-primary-600" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      {copyState === "copying" ? "复制中..." : "复制图片"}
                    </>
                  )}
                </Button>
                <Button
                  variant="primary"
                  className="h-9 px-3 py-1.5 text-xs"
                  disabled={!previewBlob || previewLoading}
                  onClick={handleDownloadFromPreview}
                >
                  {downloadDone ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      已下载
                    </>
                  ) : (
                    <>
                      <Download className="h-3.5 w-3.5" />
                      下载 PNG
                    </>
                  )}
                </Button>
                <Button
                  variant="ghost"
                  className="h-9 w-9 p-0"
                  aria-label="关闭预览"
                  onClick={closePreview}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <div className="border-b border-ink/8 bg-canvas/45 px-5 py-3">
              {renderColumnSelector(true)}
            </div>
            <div className="overflow-auto bg-canvas/70 p-4 sm:p-6">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt={`${strategyName} 多方案对比分享图`}
                  className={cn(
                    "mx-auto block h-auto max-w-full rounded-2xl shadow-lg transition-opacity",
                    previewLoading && "opacity-60",
                  )}
                />
              ) : (
                <div className="flex h-64 items-center justify-center text-sm text-ink/50">
                  正在生成分享图...
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
