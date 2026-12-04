export interface Money {
  amount: string;
  currency: string;
}

export type CapitalDayCountConvention = "ACT_365" | "ACT_360";

export type DepositDayCountConvention = "ACT_365" | "ACT_360" | "MONTHLY_12";

export type RateDirection = "SOURCE_TO_TARGET" | "TARGET_TO_SOURCE";

export type FeeType = "NONE" | "FIXED" | "PERCENTAGE";

export type FeeSide = "SOURCE" | "TARGET";

export type DateMode = "AUTO_CHAIN" | "FIXED";

export type DepositDurationPreset =
  | "7D"
  | "14D"
  | "1M"
  | "3M"
  | "6M"
  | "1Y"
  | "CUSTOM_DAYS"
  | "CUSTOM_DATE";

export interface CapitalNode {
  id: string;
  type: "CAPITAL";
  name: string;
  amount: string;
  currency: string;
  /** Annual capital cost rate in percent, e.g. "3" means 3% per year (daily accrual). */
  annualCostRatePercent: string;
  startDate: string;
  dayCountConvention: CapitalDayCountConvention;
  note?: string;
}

export interface ExchangeNode {
  id: string;
  type: "EXCHANGE";
  name: string;
  bankName?: string;
  enabled: boolean;
  sourceCurrency: string;
  targetCurrency: string;
  /** Empty or null means use all available balance of sourceCurrency. */
  inputAmount: string | null;
  rate: string;
  rateDirection: RateDirection;
  feeType: FeeType;
  feeValue: string;
  feeSide: FeeSide;
  dateMode: DateMode;
  offsetDays: number;
  fixedDate?: string;
  note?: string;
}

export interface DepositNode {
  id: string;
  type: "DEPOSIT";
  name: string;
  bankName?: string;
  enabled: boolean;
  currency: string;
  /** Empty or null means use all available balance of currency (auto-compounds prior matured deposits). */
  principalAmount: string | null;
  /** Annual deposit interest rate in percent, e.g. "4.8" means 4.8%. */
  annualRatePercent: string;
  durationPreset: DepositDurationPreset;
  customDays?: number;
  customMaturityDate?: string;
  dayCountConvention: DepositDayCountConvention;
  dateMode: DateMode;
  offsetDays: number;
  fixedDate?: string;
  note?: string;
}

export type StrategyNode = CapitalNode | ExchangeNode | DepositNode;

export type OperationNode = ExchangeNode | DepositNode;

export interface Scenario {
  id: string;
  name: string;
  note?: string;
  enabled: boolean;
  locked?: boolean;
  capital: CapitalNode;
  nodes: OperationNode[];
  valuationDateMode: "AUTO_LATEST" | "FIXED";
  fixedValuationDate?: string;
}

export interface Strategy {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  scenarios: Scenario[];
}

export type ValidationSeverity = "ERROR" | "WARNING";

export interface ValidationIssue {
  severity: ValidationSeverity;
  code: string;
  message: string;
  nodeId?: string;
}

export interface CurrencyPoolBalance {
  currency: string;
  available: string;
  locked: string;
  total: string;
}

export interface NodeExecutionResult {
  nodeId: string;
  nodeType: StrategyNode["type"];
  nodeName: string;
  bankName?: string;
  enabled: boolean;
  status: "SUCCESS" | "WARNING" | "ERROR" | "SKIPPED";
  startDate: string;
  endDate: string;
  durationDays: number;
  inputs: Money[];
  outputs: Money[];
  fees: Money[];
  interest: Money[];
  poolAfter: CurrencyPoolBalance[];
  issues: ValidationIssue[];
  details: Record<string, string>;
}

export interface SameCurrencyOutcome {
  currency: string;
  initialAmount: string;
  finalAmount: string;
  capitalCost: string;
  netProfit: string;
  returnRatePercent: string;
  annualizedReturnPercent: string | null;
}

export interface BreakEvenRate {
  targetCurrency: string;
  capitalCurrency: string;
  /** 1 targetCurrency = rate capitalCurrency */
  rate: string;
  targetAmount: string;
  requiredCapitalAmount: string;
}

export interface ScenarioExecutionResult {
  scenarioId: string;
  scenarioName: string;
  status: "SUCCESS" | "WARNING" | "ERROR";
  startDate: string;
  valuationDate: string;
  totalDays: number;
  initialCapital: Money;
  nodeResults: NodeExecutionResult[];
  finalBalances: CurrencyPoolBalance[];
  totalInterest: Money[];
  totalFees: Money[];
  capitalCost: Money;
  sameCurrencyOutcome: SameCurrencyOutcome | null;
  breakEvenRate: BreakEvenRate | null;
  issues: ValidationIssue[];
}

export interface ScenarioComparisonItem {
  scenarioId: string;
  scenarioName: string;
  enabled: boolean;
  result: ScenarioExecutionResult;
  rank: number | null;
  /** Difference vs rank #1 in the shared final currency (null if not comparable). */
  diffFromBest: string | null;
}

export interface StrategyComparisonResult {
  comparable: boolean;
  comparableCurrency: string | null;
  comparableMetric: "NET_PROFIT" | "FINAL_AMOUNT" | null;
  reason?: string;
  items: ScenarioComparisonItem[];
}
