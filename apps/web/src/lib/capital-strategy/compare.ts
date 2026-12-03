import { Decimal, formatCurrencyFixed } from "./decimal";
import { executeScenario } from "./engine";
import type {
  ScenarioComparisonItem,
  ScenarioExecutionResult,
  Strategy,
  StrategyComparisonResult,
} from "./types";

function singleFinalCurrency(res: ScenarioExecutionResult): string | null {
  const nonZero = res.finalBalances.filter((b) => new Decimal(b.total).gt(0));
  if (nonZero.length !== 1) return null;
  return nonZero[0].currency;
}

export function compareScenarios(strategy: Strategy): StrategyComparisonResult {
  const executed: ScenarioComparisonItem[] = strategy.scenarios.map((scenario) => ({
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    enabled: scenario.enabled,
    result: executeScenario(scenario),
    rank: null,
    diffFromBest: null,
  }));

  const validEnabled = executed.filter(
    (item) => item.enabled && item.result.status !== "ERROR",
  );

  if (validEnabled.length < 2) {
    return {
      comparable: false,
      comparableCurrency: null,
      comparableMetric: null,
      reason: "至少需要 2 个已启用且计算无错误的方案才能排名对比。",
      items: executed,
    };
  }

  const currencies = validEnabled.map((item) => singleFinalCurrency(item.result));
  const firstCurrency = currencies[0];
  const allSameCurrency =
    firstCurrency !== null && currencies.every((c) => c === firstCurrency);

  if (!allSameCurrency || !firstCurrency) {
    return {
      comparable: false,
      comparableCurrency: null,
      comparableMetric: null,
      reason: "各方案最终持仓币种不一致（或包含多币种余额），不跨币种强行排名。",
      items: executed,
    };
  }

  const allHaveSameCurrencyOutcome = validEnabled.every(
    (item) =>
      item.result.sameCurrencyOutcome !== null &&
      item.result.sameCurrencyOutcome.currency === firstCurrency,
  );

  const metric: "NET_PROFIT" | "FINAL_AMOUNT" = allHaveSameCurrencyOutcome
    ? "NET_PROFIT"
    : "FINAL_AMOUNT";

  const getMetricValue = (item: ScenarioComparisonItem): Decimal => {
    if (metric === "NET_PROFIT" && item.result.sameCurrencyOutcome) {
      return new Decimal(item.result.sameCurrencyOutcome.netProfit);
    }
    const bal = item.result.finalBalances.find((b) => b.currency === firstCurrency);
    return bal ? new Decimal(bal.total) : new Decimal(0);
  };

  const sortedValid = [...validEnabled].sort((a, b) => {
    const primary = getMetricValue(b).comparedTo(getMetricValue(a));
    if (primary !== 0) return primary;
    if (
      a.result.capitalCost.currency === b.result.capitalCost.currency
    ) {
      return new Decimal(a.result.capitalCost.amount).comparedTo(
        new Decimal(b.result.capitalCost.amount),
      );
    }
    return 0;
  });
  const bestValue = getMetricValue(sortedValid[0]);

  const rankMap = new Map<string, { rank: number; diff: string }>();
  sortedValid.forEach((item, idx) => {
    const val = getMetricValue(item);
    const diff = val.minus(bestValue);
    rankMap.set(item.scenarioId, {
      rank: idx + 1,
      diff: formatCurrencyFixed(diff, firstCurrency),
    });
  });

  const enriched = executed
    .map((item) => {
      const ranked = rankMap.get(item.scenarioId);
      if (!ranked) return item;
      return {
        ...item,
        rank: ranked.rank,
        diffFromBest: ranked.diff,
      };
    })
    .sort((a, b) => {
      if (a.rank !== null && b.rank !== null) return a.rank - b.rank;
      if (a.rank !== null) return -1;
      if (b.rank !== null) return 1;
      return 0;
    });

  return {
    comparable: true,
    comparableCurrency: firstCurrency,
    comparableMetric: metric,
    items: enriched,
  };
}
