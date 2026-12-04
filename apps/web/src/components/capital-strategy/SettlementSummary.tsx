import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";

import {
  Decimal,
  formatMoneyDisplay,
  type Scenario,
  type ScenarioExecutionResult,
} from "../../lib/capital-strategy";
import { cn } from "../../lib/utils";
import { Badge, Card, CardHeader, Input, Select } from "../ui";

interface SettlementSummaryProps {
  scenario: Scenario;
  execution: ScenarioExecutionResult;
  locked?: boolean;
  onUpdateValuation: (patch: {
    valuationDateMode?: "AUTO_LATEST" | "FIXED";
    fixedValuationDate?: string;
  }) => void;
}

export function SettlementSummary({
  scenario,
  execution,
  locked = false,
  onUpdateValuation,
}: SettlementSummaryProps) {
  const netProfitNum = execution.sameCurrencyOutcome
    ? new Decimal(execution.sameCurrencyOutcome.netProfit)
    : null;

  return (
    <Card>
      <CardHeader
        title="最终结算"
        description={`资金占用 ${execution.totalDays} 天（${execution.startDate} → ${execution.valuationDate}）· 绝不自动假设跨币种汇率`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              className="h-9 w-auto text-xs"
              disabled={locked}
              value={scenario.valuationDateMode}
              onChange={(e) =>
                onUpdateValuation({
                  valuationDateMode: e.target.value as "AUTO_LATEST" | "FIXED",
                  fixedValuationDate:
                    e.target.value === "FIXED"
                      ? scenario.fixedValuationDate || execution.valuationDate
                      : scenario.fixedValuationDate,
                })
              }
            >
              <option value="AUTO_LATEST">估值日：自动（最晚节点日）</option>
              <option value="FIXED">估值日：手动指定</option>
            </Select>
            {scenario.valuationDateMode === "FIXED" ? (
              <Input
                type="date"
                disabled={locked}
                className="h-9 w-40 text-xs"
                value={scenario.fixedValuationDate ?? execution.valuationDate}
                onChange={(e) =>
                  onUpdateValuation({ fixedValuationDate: e.target.value })
                }
              />
            ) : null}
          </div>
        }
      />

      <div className="p-5">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {/* 最终资金 */}
          <div className="rounded-2xl border border-ink/8 bg-canvas/55 p-4">
            <p className="text-xs font-medium text-ink/50">最终资金</p>
            <div className="mt-1.5 space-y-1">
              {execution.finalBalances.length > 0 ? (
                execution.finalBalances.map((b) => (
                  <div key={b.currency}>
                    <p className="text-base font-semibold text-ink">
                      {formatMoneyDisplay(b.total, b.currency)}
                    </p>
                    {new Decimal(b.locked).gt(0) ? (
                      <p className="text-[11px] text-amber-700">
                        含锁定：{formatMoneyDisplay(b.locked, b.currency)}
                      </p>
                    ) : null}
                  </div>
                ))
              ) : (
                <p className="text-base font-semibold text-ink/40">—</p>
              )}
            </div>
          </div>

          {/* 累计存款利息 */}
          <div className="rounded-2xl border border-ink/8 bg-canvas/55 p-4">
            <p className="text-xs font-medium text-ink/50">累计存款利息</p>
            <div className="mt-1.5 space-y-1">
              {execution.totalInterest.length > 0 ? (
                execution.totalInterest.map((m) => (
                  <p key={m.currency} className="text-base font-semibold text-emerald-700">
                    +{formatMoneyDisplay(m.amount, m.currency)}
                  </p>
                ))
              ) : (
                <p className="text-base font-semibold text-ink/45">0.00</p>
              )}
            </div>
          </div>

          {/* 累计手续费 */}
          <div className="rounded-2xl border border-ink/8 bg-canvas/55 p-4">
            <p className="text-xs font-medium text-ink/50">累计手续费</p>
            <div className="mt-1.5 space-y-1">
              {execution.totalFees.length > 0 ? (
                execution.totalFees.map((m) => (
                  <p key={m.currency} className="text-base font-semibold text-amber-700">
                    -{formatMoneyDisplay(m.amount, m.currency)}
                  </p>
                ))
              ) : (
                <p className="text-base font-semibold text-ink/45">0.00</p>
              )}
            </div>
          </div>

          {/* 累计资金成本 */}
          <div className="rounded-2xl border border-ink/8 bg-canvas/55 p-4">
            <p className="text-xs font-medium text-ink/50">
              累计资金成本（{scenario.capital.annualCostRatePercent || "0"}% / 天）
            </p>
            <p className="mt-1.5 text-base font-semibold text-ink">
              {formatMoneyDisplay(execution.capitalCost.amount, execution.capitalCost.currency)}
            </p>
            <p className="mt-0.5 text-[11px] text-ink/45">
              按 {execution.totalDays} 天 ·{" "}
              {scenario.capital.dayCountConvention === "ACT_360" ? "ACT/360" : "ACT/365"}
            </p>
          </div>

          {/* 精确结论：同币种净收益 OR 单一外币保本汇率 */}
          <div className="rounded-2xl border border-primary-200 bg-primary-50/50 p-4">
            {execution.sameCurrencyOutcome && netProfitNum ? (
              <>
                <p className="text-xs font-medium text-primary-800">精确净收益（同币种）</p>
                <p
                  className={cn(
                    "mt-1.5 text-base font-semibold",
                    netProfitNum.gt(0)
                      ? "text-emerald-700"
                      : netProfitNum.lt(0)
                        ? "text-red-600"
                        : "text-ink",
                  )}
                >
                  {netProfitNum.gt(0) ? "+" : ""}
                  {formatMoneyDisplay(
                    execution.sameCurrencyOutcome.netProfit,
                    execution.sameCurrencyOutcome.currency,
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-ink/60">
                  收益率 {execution.sameCurrencyOutcome.returnRatePercent}%
                  {execution.sameCurrencyOutcome.annualizedReturnPercent
                    ? ` · 年化 ${execution.sameCurrencyOutcome.annualizedReturnPercent}%`
                    : ""}
                </p>
              </>
            ) : execution.breakEvenRate ? (
              <>
                <p className="text-xs font-medium text-primary-800">保本汇率（未换回）</p>
                <p className="mt-1.5 text-base font-semibold text-ink">
                  1 {execution.breakEvenRate.targetCurrency} = {execution.breakEvenRate.rate}{" "}
                  {execution.breakEvenRate.capitalCurrency}
                </p>
                <p className="mt-0.5 text-[11px] text-ink/60">
                  结汇高于此价即覆盖本金与资金成本
                </p>
              </>
            ) : (
              <>
                <p className="text-xs font-medium text-ink/55">最终结论</p>
                <p className="mt-1.5 text-xs text-ink/55">
                  {execution.status === "ERROR"
                    ? "存在配置错误，请先修正红色节点"
                    : "期末含多种外币，添加结汇节点后即可精确计算净收益"}
                </p>
              </>
            )}
          </div>
        </div>

        {/* Status / Issues */}
        {execution.issues.length > 0 ? (
          <div className="mt-4 space-y-2">
            {execution.issues.map((issue, idx) => (
              <div
                key={`${issue.code}-${idx}`}
                className={cn(
                  "flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs",
                  issue.severity === "ERROR"
                    ? "border-red-200 bg-red-50 text-red-700"
                    : "border-amber-200 bg-amber-50 text-amber-800",
                )}
              >
                {issue.severity === "ERROR" ? (
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span>{issue.message}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-4 flex items-center gap-2 text-xs text-ink/50">
            <CheckCircle2 className="h-3.5 w-3.5 text-primary-600" />
            <span>
              初始本金 {formatMoneyDisplay(execution.initialCapital.amount, execution.initialCapital.currency)}
              ，全部节点计算通过。
            </span>
            <Badge tone="green">Decimal 高精度</Badge>
          </div>
        )}
      </div>
    </Card>
  );
}
