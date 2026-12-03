import { Trophy } from "lucide-react";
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
  Decimal,
  formatMoneyDisplay,
  type StrategyComparisonResult,
} from "../../lib/capital-strategy";
import { Badge, Card, CardHeader } from "../ui";

interface CompareViewProps {
  comparison: StrategyComparisonResult;
  onSelectScenario: (scenarioId: string) => void;
}

export function CompareView({ comparison, onSelectScenario }: CompareViewProps) {
  const chartData =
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
      : [];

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
        />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[840px] text-left text-sm">
            <thead>
              <tr className="border-b border-ink/8 bg-canvas/50 text-xs font-semibold text-ink/55">
                <th className="min-w-28 whitespace-nowrap px-4 py-3">排名</th>
                <th className="whitespace-nowrap px-4 py-3">方案</th>
                <th className="whitespace-nowrap px-4 py-3">初始本金</th>
                <th className="whitespace-nowrap px-4 py-3">占用天数</th>
                <th className="whitespace-nowrap px-4 py-3">最终资金</th>
                <th className="whitespace-nowrap px-4 py-3">累计利息</th>
                <th className="whitespace-nowrap px-4 py-3">累计手续费</th>
                <th className="whitespace-nowrap px-4 py-3">资金成本</th>
                <th className="whitespace-nowrap px-4 py-3">净收益 / 保本汇率</th>
                {comparison.comparable ? (
                  <th className="whitespace-nowrap px-4 py-3">较最优差额</th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/6">
              {comparison.items.map((item) => {
                const res = item.result;
                return (
                  <tr
                    key={item.scenarioId}
                    onClick={() => onSelectScenario(item.scenarioId)}
                    className="cursor-pointer transition hover:bg-primary-50/35"
                  >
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
                    <td className="px-4 py-3 font-medium text-ink">{item.scenarioName}</td>
                    <td className="px-4 py-3 text-ink/75">
                      {formatMoneyDisplay(
                        res.initialCapital.amount,
                        res.initialCapital.currency,
                      )}
                    </td>
                    <td className="px-4 py-3 text-ink/75">{res.totalDays} 天</td>
                    <td className="px-4 py-3 font-semibold text-ink">
                      {res.finalBalances.length > 0
                        ? res.finalBalances
                            .map((b) => formatMoneyDisplay(b.total, b.currency))
                            .join(" / ")
                        : "—"}
                    </td>
                    <td className="px-4 py-3 text-emerald-700">
                      {res.totalInterest.length > 0
                        ? res.totalInterest
                            .map((m) => `+${formatMoneyDisplay(m.amount, m.currency)}`)
                            .join(" / ")
                        : "0"}
                    </td>
                    <td className="px-4 py-3 text-amber-700">
                      {res.totalFees.length > 0
                        ? res.totalFees
                            .map((m) => `-${formatMoneyDisplay(m.amount, m.currency)}`)
                            .join(" / ")
                        : "0"}
                    </td>
                    <td className="px-4 py-3 text-ink/75">
                      {formatMoneyDisplay(res.capitalCost.amount, res.capitalCost.currency)}
                    </td>
                    <td className="px-4 py-3 text-xs">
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
                    {comparison.comparable ? (
                      <td className="px-4 py-3 text-xs">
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

      {chartData.length >= 2 && comparison.comparableCurrency ? (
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
    </div>
  );
}
