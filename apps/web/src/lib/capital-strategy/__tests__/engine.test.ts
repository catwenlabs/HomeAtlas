import { describe, expect, it } from "vitest";

import {
  compareScenarios,
  createDefaultExampleStrategy,
  executeScenario,
  type Scenario,
  type Strategy,
} from "../index";

function makeBaseScenario(overrides: Partial<Scenario> = {}): Scenario {
  return {
    id: "scn_1",
    name: "测试方案",
    enabled: true,
    capital: {
      id: "cap_1",
      type: "CAPITAL",
      name: "初始本金",
      amount: "100000",
      currency: "CNY",
      annualCostRatePercent: "0",
      startDate: "2026-12-03",
      dayCountConvention: "ACT_365",
    },
    nodes: [],
    valuationDateMode: "AUTO_LATEST",
    ...overrides,
  };
}

describe("Capital Strategy Engine", () => {
  it("Test Case A: CNY -> HKD -> USD -> 1M Deposit (MONTHLY_12) with per-node half-even rounding", () => {
    const scenario = makeBaseScenario({
      nodes: [
        {
          id: "ex_1",
          type: "EXCHANGE",
          name: "跨境支付通换港币",
          bankName: "跨境支付通",
          enabled: true,
          sourceCurrency: "CNY",
          targetCurrency: "HKD",
          inputAmount: null,
          rate: "1.173769",
          rateDirection: "SOURCE_TO_TARGET",
          feeType: "NONE",
          feeValue: "0",
          feeSide: "SOURCE",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
        {
          id: "ex_2",
          type: "EXCHANGE",
          name: "汇丰港币换美元",
          bankName: "汇丰香港",
          enabled: true,
          sourceCurrency: "HKD",
          targetCurrency: "USD",
          inputAmount: null,
          rate: "7.8684",
          rateDirection: "TARGET_TO_SOURCE",
          feeType: "NONE",
          feeValue: "0",
          feeSide: "SOURCE",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
        {
          id: "dep_1",
          type: "DEPOSIT",
          name: "美元 1 个月定期",
          bankName: "汇丰香港",
          enabled: true,
          currency: "USD",
          principalAmount: null,
          annualRatePercent: "4.8",
          durationPreset: "1M",
          dayCountConvention: "MONTHLY_12",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
      ],
    });

    const res = executeScenario(scenario);
    expect(res.status).toBe("SUCCESS");
    // 100000 * 1.173769 = 117376.90 HKD
    expect(res.nodeResults[1].outputs).toEqual([{ amount: "117376.90", currency: "HKD" }]);
    // 117376.90 / 7.8684 = 14917.50546... -> 14917.51 USD (ROUND_HALF_EVEN)
    expect(res.nodeResults[2].outputs).toEqual([{ amount: "14917.51", currency: "USD" }]);
    // 14917.51 * 4.8% / 12 = 59.67004 -> 59.67 USD
    expect(res.nodeResults[3].interest).toEqual([{ amount: "59.67", currency: "USD" }]);
    expect(res.finalBalances).toEqual([
      { currency: "USD", available: "14977.18", locked: "0.00", total: "14977.18" },
    ]);
    expect(res.totalInterest).toEqual([{ amount: "59.67", currency: "USD" }]);
    expect(res.capitalCost).toEqual({ amount: "0.00", currency: "CNY" });
    expect(res.sameCurrencyOutcome).toBeNull();
    // Break-even: 100000 / 14977.18 = 6.6768...
    expect(res.breakEvenRate).toEqual({
      targetCurrency: "USD",
      capitalCurrency: "CNY",
      rate: "6.6768",
      targetAmount: "14977.18",
      requiredCapitalAmount: "100000.00",
    });
  });

  it("Test Case B & C: Daily capital cost calculation (3% vs 0% over 30 days ACT/365)", () => {
    const withCost = makeBaseScenario({
      capital: {
        id: "cap_1",
        type: "CAPITAL",
        name: "有成本本金",
        amount: "100000",
        currency: "CNY",
        annualCostRatePercent: "3",
        startDate: "2026-12-03",
        dayCountConvention: "ACT_365",
      },
      nodes: [
        {
          id: "dep_1",
          type: "DEPOSIT",
          name: "30天定存",
          enabled: true,
          currency: "CNY",
          principalAmount: null,
          annualRatePercent: "2",
          durationPreset: "CUSTOM_DAYS",
          customDays: 30,
          dayCountConvention: "ACT_365",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
      ],
    });

    const resCost = executeScenario(withCost);
    expect(resCost.totalDays).toBe(30);
    // 100000 * 3% * 30 / 365 = 246.5753... -> 246.58 CNY
    expect(resCost.capitalCost).toEqual({ amount: "246.58", currency: "CNY" });
    // Interest: 100000 * 2% * 30 / 365 = 164.38 CNY
    expect(resCost.totalInterest).toEqual([{ amount: "164.38", currency: "CNY" }]);
    // Net profit: 100164.38 - 100000 - 246.58 = -82.20 CNY
    expect(resCost.sameCurrencyOutcome?.netProfit).toBe("-82.20");

    const zeroCost = makeBaseScenario({
      ...withCost,
      capital: { ...withCost.capital, annualCostRatePercent: "0" },
    });
    const resZero = executeScenario(zeroCost);
    expect(resZero.capitalCost).toEqual({ amount: "0.00", currency: "CNY" });
    expect(resZero.sameCurrencyOutcome?.netProfit).toBe("164.38");
  });

  it("Chained sequential deposits (7 days @ 5.2% -> 3 months @ 4.5%) do not overlap and auto-compound", () => {
    const scenario = makeBaseScenario({
      capital: {
        id: "cap_1",
        type: "CAPITAL",
        name: "美元本金",
        amount: "10000",
        currency: "USD",
        annualCostRatePercent: "0",
        startDate: "2026-01-01",
        dayCountConvention: "ACT_365",
      },
      nodes: [
        {
          id: "dep_7d",
          type: "DEPOSIT",
          name: "7 天定期",
          enabled: true,
          currency: "USD",
          principalAmount: null,
          annualRatePercent: "5.2",
          durationPreset: "7D",
          dayCountConvention: "ACT_365",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
        {
          id: "dep_3m",
          type: "DEPOSIT",
          name: "3 个月定期",
          enabled: true,
          currency: "USD",
          principalAmount: null,
          annualRatePercent: "4.5",
          durationPreset: "3M",
          dayCountConvention: "ACT_365",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
      ],
    });

    const res = executeScenario(scenario);
    expect(res.status).toBe("SUCCESS");
    // Deposit 1: 2026-01-01 -> 2026-01-08 (7 days)
    expect(res.nodeResults[1].startDate).toBe("2026-01-01");
    expect(res.nodeResults[1].endDate).toBe("2026-01-08");
    expect(res.nodeResults[1].durationDays).toBe(7);
    // 10000 * 5.2% * 7 / 365 = 9.9726... -> 9.97
    expect(res.nodeResults[1].interest).toEqual([{ amount: "9.97", currency: "USD" }]);

    // Deposit 2: starts 2026-01-08 -> 2026-04-08 (90 days), principal = 10009.97
    expect(res.nodeResults[2].startDate).toBe("2026-01-08");
    expect(res.nodeResults[2].endDate).toBe("2026-04-08");
    expect(res.nodeResults[2].durationDays).toBe(90);
    expect(res.nodeResults[2].inputs).toEqual([{ amount: "10009.97", currency: "USD" }]);
    // 10009.97 * 4.5% * 90 / 365 = 111.0695... -> 111.07
    expect(res.nodeResults[2].interest).toEqual([{ amount: "111.07", currency: "USD" }]);
    expect(res.totalDays).toBe(97);
    expect(res.totalInterest).toEqual([{ amount: "121.04", currency: "USD" }]);
    expect(res.sameCurrencyOutcome?.finalAmount).toBe("10121.04");
  });

  it("Blocks overlapping fixed dates between sequential deposits", () => {
    const scenario = makeBaseScenario({
      nodes: [
        {
          id: "dep_1",
          type: "DEPOSIT",
          name: "7 天定期",
          enabled: true,
          currency: "CNY",
          principalAmount: null,
          annualRatePercent: "3",
          durationPreset: "7D",
          dayCountConvention: "ACT_365",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
        {
          id: "dep_2",
          type: "DEPOSIT",
          name: "重叠的定期",
          enabled: true,
          currency: "CNY",
          principalAmount: null,
          annualRatePercent: "4",
          durationPreset: "1M",
          dayCountConvention: "ACT_365",
          dateMode: "FIXED",
          offsetDays: 0,
          fixedDate: "2026-12-05", // Before 2026-12-10 maturity!
        },
      ],
    });

    const res = executeScenario(scenario);
    expect(res.status).toBe("ERROR");
    expect(res.issues.some((i) => i.code === "DATE_OVERLAP")).toBe(true);
  });

  it("Tracks continuous daily capital cost across multi-day gaps and deposits (Test Case F)", () => {
    const scenario = makeBaseScenario({
      capital: {
        id: "cap_1",
        type: "CAPITAL",
        name: "初始本金",
        amount: "100000",
        currency: "CNY",
        annualCostRatePercent: "3",
        startDate: "2026-01-01",
        dayCountConvention: "ACT_365",
      },
      nodes: [
        {
          id: "ex_1",
          type: "EXCHANGE",
          name: "第1天 CNY->HKD",
          enabled: true,
          sourceCurrency: "CNY",
          targetCurrency: "HKD",
          inputAmount: null,
          rate: "1.1",
          rateDirection: "SOURCE_TO_TARGET",
          feeType: "NONE",
          feeValue: "0",
          feeSide: "SOURCE",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
        {
          id: "ex_2",
          type: "EXCHANGE",
          name: "第5天 HKD->USD",
          enabled: true,
          sourceCurrency: "HKD",
          targetCurrency: "USD",
          inputAmount: null,
          rate: "7.8",
          rateDirection: "TARGET_TO_SOURCE",
          feeType: "NONE",
          feeValue: "0",
          feeSide: "SOURCE",
          dateMode: "AUTO_CHAIN",
          offsetDays: 4,
        },
        {
          id: "dep_1",
          type: "DEPOSIT",
          name: "第10天 USD 30天定存",
          enabled: true,
          currency: "USD",
          principalAmount: null,
          annualRatePercent: "4.5",
          durationPreset: "CUSTOM_DAYS",
          customDays: 30,
          dayCountConvention: "ACT_365",
          dateMode: "AUTO_CHAIN",
          offsetDays: 5,
        },
      ],
    });

    const res = executeScenario(scenario);
    expect(res.status).toBe("SUCCESS");
    // 0 + 4 + 5 + 30 = 39 days total from 2026-01-01 to 2026-02-09
    expect(res.totalDays).toBe(39);
    // 100000 * 3% * 39 / 365 = 320.5479... -> 320.55 CNY
    expect(res.capitalCost).toEqual({ amount: "320.55", currency: "CNY" });
  });

  it("Handles exchange fees (SOURCE & TARGET sides) and round-trip net profit back to CNY", () => {
    const scenario = makeBaseScenario({
      capital: {
        id: "cap_1",
        type: "CAPITAL",
        name: "本金",
        amount: "100000",
        currency: "CNY",
        annualCostRatePercent: "2",
        startDate: "2026-01-01",
        dayCountConvention: "ACT_365",
      },
      nodes: [
        {
          id: "ex_1",
          type: "EXCHANGE",
          name: "购汇美元",
          enabled: true,
          sourceCurrency: "CNY",
          targetCurrency: "USD",
          inputAmount: null,
          rate: "7.2",
          rateDirection: "TARGET_TO_SOURCE",
          feeType: "FIXED",
          feeValue: "100",
          feeSide: "SOURCE",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
        {
          id: "dep_1",
          type: "DEPOSIT",
          name: "美元 30 天定存",
          enabled: true,
          currency: "USD",
          principalAmount: null,
          annualRatePercent: "5",
          durationPreset: "CUSTOM_DAYS",
          customDays: 30,
          dayCountConvention: "ACT_365",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
        {
          id: "ex_2",
          type: "EXCHANGE",
          name: "结汇回人民币",
          enabled: true,
          sourceCurrency: "USD",
          targetCurrency: "CNY",
          inputAmount: null,
          rate: "7.25",
          rateDirection: "SOURCE_TO_TARGET",
          feeType: "PERCENTAGE",
          feeValue: "0.1",
          feeSide: "TARGET",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
      ],
    });

    const res = executeScenario(scenario);
    expect(res.status).toBe("SUCCESS");
    expect(res.sameCurrencyOutcome).not.toBeNull();
    expect(res.sameCurrencyOutcome?.currency).toBe("CNY");
    expect(res.breakEvenRate).toBeNull();
    expect(res.totalFees.length).toBe(1);
    expect(res.totalFees[0].currency).toBe("CNY");
  });

  it("Warns when valuation date is before deposit maturity", () => {
    const scenario = makeBaseScenario({
      valuationDateMode: "FIXED",
      fixedValuationDate: "2026-12-15",
      nodes: [
        {
          id: "dep_1",
          type: "DEPOSIT",
          name: "1个月定存",
          enabled: true,
          currency: "CNY",
          principalAmount: null,
          annualRatePercent: "3",
          durationPreset: "1M",
          dayCountConvention: "ACT_365",
          dateMode: "AUTO_CHAIN",
          offsetDays: 0,
        },
      ],
    });

    const res = executeScenario(scenario);
    expect(res.status).toBe("WARNING");
    expect(res.issues.some((i) => i.code === "DEPOSIT_NOT_MATURED")).toBe(true);
    expect(res.finalBalances).toEqual([
      { currency: "CNY", available: "0.00", locked: "100000.00", total: "100000.00" },
    ]);
  });

  it("Compares multiple scenarios cleanly, sorts #1 first, and refuses cross-currency ranking", () => {
    const example = createDefaultExampleStrategy("2026-12-03");
    // Put the higher-cost scenario first to verify #1 (lower cost) is sorted to index 0.
    const reversedOrder: Strategy = {
      ...example,
      scenarios: [example.scenarios[1], example.scenarios[0]],
    };
    const cmp = compareScenarios(reversedOrder);
    expect(cmp.comparable).toBe(true);
    expect(cmp.comparableCurrency).toBe("USD");
    expect(cmp.items).toHaveLength(2);
    expect(cmp.items[0].rank).toBe(1);
    expect(cmp.items[0].scenarioId).toBe(example.scenarios[0].id);
    expect(cmp.items[1].rank).toBe(2);

    // Change scenario B to stay in CNY so final currencies differ.
    const mixed: Strategy = {
      ...example,
      scenarios: [
        example.scenarios[0],
        { ...example.scenarios[1], nodes: [] },
      ],
    };
    const cmpMixed = compareScenarios(mixed);
    expect(cmpMixed.comparable).toBe(false);
    expect(cmpMixed.reason).toContain("最终持仓币种不一致");
  });
});
