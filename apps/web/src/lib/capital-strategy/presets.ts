import type { DepositNode, ExchangeNode, Scenario, Strategy } from "./types";

export function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function createExchangeNode(
  sourceCurrency: string,
  targetCurrency?: string,
): ExchangeNode {
  const dst = targetCurrency ?? (sourceCurrency === "CNY" ? "HKD" : sourceCurrency === "HKD" ? "USD" : "CNY");
  return {
    id: makeId("node"),
    type: "EXCHANGE",
    name: `${sourceCurrency} → ${dst} 换汇`,
    bankName: "",
    enabled: true,
    sourceCurrency,
    targetCurrency: dst,
    inputAmount: null,
    rate: "1",
    rateDirection: "SOURCE_TO_TARGET",
    feeType: "NONE",
    feeValue: "0",
    feeSide: "SOURCE",
    dateMode: "AUTO_CHAIN",
    offsetDays: 0,
    note: "",
  };
}

export function createDepositNode(currency: string): DepositNode {
  return {
    id: makeId("node"),
    type: "DEPOSIT",
    name: `${currency} 定期存款`,
    bankName: "",
    enabled: true,
    currency,
    principalAmount: null,
    annualRatePercent: "4.0",
    durationPreset: "1M",
    dayCountConvention: "ACT_365",
    dateMode: "AUTO_CHAIN",
    offsetDays: 0,
    note: "",
  };
}

export function createBlankScenario(name = "新方案", startDate = todayIso()): Scenario {
  return {
    id: makeId("scn"),
    name,
    note: "",
    enabled: true,
    capital: {
      id: makeId("cap"),
      type: "CAPITAL",
      name: "初始本金",
      amount: "100000",
      currency: "CNY",
      annualCostRatePercent: "0",
      startDate,
      dayCountConvention: "ACT_365",
      note: "",
    },
    nodes: [],
    valuationDateMode: "AUTO_LATEST",
  };
}

export function createDefaultExampleStrategy(startDate = todayIso()): Strategy {
  const nowIso = new Date().toISOString();

  const buildNodes = (): Array<ExchangeNode | DepositNode> => [
    {
      id: makeId("node"),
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
      note: "",
    },
    {
      id: makeId("node"),
      type: "EXCHANGE",
      name: "港币兑换美元",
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
      note: "银行报价：1 USD = 7.8684 HKD",
    },
    {
      id: makeId("node"),
      type: "DEPOSIT",
      name: "美元 7 天新资金定存",
      bankName: "汇丰香港",
      enabled: true,
      currency: "USD",
      principalAmount: null,
      annualRatePercent: "5.2",
      durationPreset: "7D",
      dayCountConvention: "ACT_365",
      dateMode: "AUTO_CHAIN",
      offsetDays: 0,
      note: "7 天到期后本息转入下一笔定期",
    },
    {
      id: makeId("node"),
      type: "DEPOSIT",
      name: "美元 3 个月定期存款",
      bankName: "汇丰香港",
      enabled: true,
      currency: "USD",
      principalAmount: null,
      annualRatePercent: "4.5",
      durationPreset: "3M",
      dayCountConvention: "ACT_365",
      dateMode: "AUTO_CHAIN",
      offsetDays: 0,
      note: "紧接 7 天定存到期日，独立计息不叠加",
    },
  ];

  const scenarioA: Scenario = {
    id: makeId("scn"),
    name: "方案 A · 自有资金 (0% 成本)",
    note: "CNY → HKD → USD → 7天定存 → 3个月定存",
    enabled: true,
    capital: {
      id: makeId("cap"),
      type: "CAPITAL",
      name: "自有人民币本金",
      amount: "100000",
      currency: "CNY",
      annualCostRatePercent: "0",
      startDate,
      dayCountConvention: "ACT_365",
      note: "",
    },
    nodes: buildNodes(),
    valuationDateMode: "AUTO_LATEST",
  };

  const scenarioB: Scenario = {
    id: makeId("scn"),
    name: "方案 B · 有成本资金 (3% 年化)",
    note: "相同路径，本金按年化 3% 按天计算资金成本",
    enabled: true,
    capital: {
      id: makeId("cap"),
      type: "CAPITAL",
      name: "有成本人民币本金",
      amount: "100000",
      currency: "CNY",
      annualCostRatePercent: "3",
      startDate,
      dayCountConvention: "ACT_365",
      note: "",
    },
    nodes: buildNodes(),
    valuationDateMode: "AUTO_LATEST",
  };

  return {
    id: makeId("str"),
    name: "10 万人民币跨境换汇存美元（示例）",
    description: "演示多跳换汇、串联定期存款（7天+3个月）以及资金成本率对比，可直接修改或删除。",
    createdAt: nowIso,
    updatedAt: nowIso,
    scenarios: [scenarioA, scenarioB],
  };
}
