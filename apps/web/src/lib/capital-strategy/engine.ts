import {
  addDays,
  compareIsoDate,
  diffDays,
  isValidIsoDate,
  resolveDepositMaturity,
} from "./date";
import {
  Decimal,
  formatCurrencyFixed,
  parseDecimal,
  quantizeCurrency,
} from "./decimal";
import type {
  BreakEvenRate,
  CurrencyPoolBalance,
  DepositNode,
  ExchangeNode,
  Money,
  NodeExecutionResult,
  SameCurrencyOutcome,
  Scenario,
  ScenarioExecutionResult,
  ValidationIssue,
} from "./types";

interface PoolBucket {
  available: Decimal;
  locked: Decimal;
}

interface ActiveDeposit {
  nodeId: string;
  nodeName: string;
  currency: string;
  principal: Decimal;
  interest: Decimal;
  startDate: string;
  maturityDate: string;
  released: boolean;
}

function getBucket(pool: Map<string, PoolBucket>, currency: string): PoolBucket {
  let bucket = pool.get(currency);
  if (!bucket) {
    bucket = { available: new Decimal(0), locked: new Decimal(0) };
    pool.set(currency, bucket);
  }
  return bucket;
}

function snapshotPool(pool: Map<string, PoolBucket>): CurrencyPoolBalance[] {
  const result: CurrencyPoolBalance[] = [];
  for (const [currency, bucket] of pool.entries()) {
    const total = bucket.available.plus(bucket.locked);
    if (total.gt(0) || bucket.available.gt(0) || bucket.locked.gt(0)) {
      result.push({
        currency,
        available: formatCurrencyFixed(bucket.available, currency),
        locked: formatCurrencyFixed(bucket.locked, currency),
        total: formatCurrencyFixed(total, currency),
      });
    }
  }
  return result;
}

function addMoneyTotal(map: Map<string, Decimal>, currency: string, delta: Decimal): void {
  if (delta.lte(0)) return;
  const prev = map.get(currency) ?? new Decimal(0);
  map.set(currency, prev.plus(delta));
}

function mapToMoneyList(map: Map<string, Decimal>): Money[] {
  const list: Money[] = [];
  for (const [currency, amount] of map.entries()) {
    if (amount.gt(0)) {
      list.push({ currency, amount: formatCurrencyFixed(amount, currency) });
    }
  }
  return list;
}

function releaseMaturedDeposits(
  activeDeposits: ActiveDeposit[],
  pool: Map<string, PoolBucket>,
  interestTotals: Map<string, Decimal>,
  asOfDate: string,
): void {
  for (const dep of activeDeposits) {
    if (!dep.released && compareIsoDate(dep.maturityDate, asOfDate) <= 0) {
      const bucket = getBucket(pool, dep.currency);
      bucket.locked = Decimal.max(0, bucket.locked.minus(dep.principal));
      bucket.available = bucket.available.plus(dep.principal).plus(dep.interest);
      addMoneyTotal(interestTotals, dep.currency, dep.interest);
      dep.released = true;
    }
  }
}

function executeExchangeNode(
  node: ExchangeNode,
  nodeStartDate: string,
  pool: Map<string, PoolBucket>,
  feeTotals: Map<string, Decimal>,
): NodeExecutionResult {
  const issues: ValidationIssue[] = [];
  const src = node.sourceCurrency.trim().toUpperCase();
  const dst = node.targetCurrency.trim().toUpperCase();

  if (!src || !dst) {
    issues.push({
      severity: "ERROR",
      code: "CURRENCY_REQUIRED",
      message: "兑换节点的输入和输出币种不能为空。",
      nodeId: node.id,
    });
  } else if (src === dst) {
    issues.push({
      severity: "ERROR",
      code: "SAME_CURRENCY_EXCHANGE",
      message: `输入币种与输出币种不能相同（${src}）。`,
      nodeId: node.id,
    });
  }

  const rate = parseDecimal(node.rate);
  if (!rate || rate.lte(0)) {
    issues.push({
      severity: "ERROR",
      code: "INVALID_EXCHANGE_RATE",
      message: "兑换汇率必须大于 0。",
      nodeId: node.id,
    });
  }

  const feeVal = node.feeType === "NONE" ? new Decimal(0) : parseDecimal(node.feeValue);
  if (node.feeType !== "NONE" && (!feeVal || feeVal.lt(0))) {
    issues.push({
      severity: "ERROR",
      code: "INVALID_FEE",
      message: "手续费不能为负数或无效数字。",
      nodeId: node.id,
    });
  }

  const srcBucket = getBucket(pool, src);
  const requestedInput =
    node.inputAmount && node.inputAmount.trim() !== ""
      ? parseDecimal(node.inputAmount)
      : srcBucket.available;

  if (!requestedInput || requestedInput.lte(0)) {
    issues.push({
      severity: "ERROR",
      code: "NO_AVAILABLE_BALANCE",
      message:
        node.inputAmount && node.inputAmount.trim() !== ""
          ? "兑换金额必须大于 0。"
          : `当前可用 ${src} 余额为 0，无法执行兑换。`,
      nodeId: node.id,
    });
  } else if (requestedInput.gt(srcBucket.available)) {
    issues.push({
      severity: "ERROR",
      code: "INSUFFICIENT_BALANCE",
      message: `兑换金额 ${formatCurrencyFixed(requestedInput, src)} ${src} 超过当前可用余额 ${formatCurrencyFixed(srcBucket.available, src)} ${src}。`,
      nodeId: node.id,
    });
  }

  if (issues.some((i) => i.severity === "ERROR") || !rate || !requestedInput || !feeVal) {
    return {
      nodeId: node.id,
      nodeType: "EXCHANGE",
      nodeName: node.name,
      bankName: node.bankName,
      enabled: true,
      status: "ERROR",
      startDate: nodeStartDate,
      endDate: nodeStartDate,
      durationDays: 0,
      inputs: [],
      outputs: [],
      fees: [],
      interest: [],
      poolAfter: snapshotPool(pool),
      issues,
      details: {},
    };
  }

  const inputAmt = quantizeCurrency(requestedInput, src);
  const convert = (amount: Decimal): Decimal =>
    node.rateDirection === "SOURCE_TO_TARGET" ? amount.times(rate) : amount.div(rate);

  let feeAmt = new Decimal(0);
  let feeCurrency = node.feeSide === "TARGET" ? dst : src;
  let outputAmt = new Decimal(0);

  if (node.feeType === "NONE" || feeVal.eq(0)) {
    outputAmt = quantizeCurrency(convert(inputAmt), dst);
    feeCurrency = src;
  } else if (node.feeSide === "SOURCE") {
    feeCurrency = src;
    feeAmt =
      node.feeType === "FIXED"
        ? quantizeCurrency(feeVal, src)
        : quantizeCurrency(inputAmt.times(feeVal).div(100), src);
    if (feeAmt.gte(inputAmt)) {
      issues.push({
        severity: "ERROR",
        code: "FEE_EXCEEDS_INPUT",
        message: `手续费 ${formatCurrencyFixed(feeAmt, src)} ${src} 大于或等于输入金额 ${formatCurrencyFixed(inputAmt, src)} ${src}。`,
        nodeId: node.id,
      });
    } else {
      outputAmt = quantizeCurrency(convert(inputAmt.minus(feeAmt)), dst);
    }
  } else {
    feeCurrency = dst;
    const grossOutput = quantizeCurrency(convert(inputAmt), dst);
    feeAmt =
      node.feeType === "FIXED"
        ? quantizeCurrency(feeVal, dst)
        : quantizeCurrency(grossOutput.times(feeVal).div(100), dst);
    if (feeAmt.gte(grossOutput)) {
      issues.push({
        severity: "ERROR",
        code: "FEE_EXCEEDS_OUTPUT",
        message: `目标侧手续费 ${formatCurrencyFixed(feeAmt, dst)} ${dst} 大于或等于兑换所得 ${formatCurrencyFixed(grossOutput, dst)} ${dst}。`,
        nodeId: node.id,
      });
    } else {
      outputAmt = grossOutput.minus(feeAmt);
    }
  }

  if (issues.some((i) => i.severity === "ERROR") || outputAmt.lte(0)) {
    if (!issues.some((i) => i.severity === "ERROR")) {
      issues.push({
        severity: "ERROR",
        code: "NON_POSITIVE_OUTPUT",
        message: "兑换后输出金额必须大于 0。",
        nodeId: node.id,
      });
    }
    return {
      nodeId: node.id,
      nodeType: "EXCHANGE",
      nodeName: node.name,
      bankName: node.bankName,
      enabled: true,
      status: "ERROR",
      startDate: nodeStartDate,
      endDate: nodeStartDate,
      durationDays: 0,
      inputs: [{ amount: formatCurrencyFixed(inputAmt, src), currency: src }],
      outputs: [],
      fees: [],
      interest: [],
      poolAfter: snapshotPool(pool),
      issues,
      details: {},
    };
  }

  srcBucket.available = srcBucket.available.minus(inputAmt);
  const dstBucket = getBucket(pool, dst);
  dstBucket.available = dstBucket.available.plus(outputAmt);

  const fees: Money[] = [];
  if (feeAmt.gt(0)) {
    addMoneyTotal(feeTotals, feeCurrency, feeAmt);
    fees.push({ amount: formatCurrencyFixed(feeAmt, feeCurrency), currency: feeCurrency });
  }

  const rateLabel =
    node.rateDirection === "SOURCE_TO_TARGET"
      ? `1 ${src} = ${node.rate} ${dst}`
      : `1 ${dst} = ${node.rate} ${src}`;

  return {
    nodeId: node.id,
    nodeType: "EXCHANGE",
    nodeName: node.name,
    bankName: node.bankName,
    enabled: true,
    status: "SUCCESS",
    startDate: nodeStartDate,
    endDate: nodeStartDate,
    durationDays: 0,
    inputs: [{ amount: formatCurrencyFixed(inputAmt, src), currency: src }],
    outputs: [{ amount: formatCurrencyFixed(outputAmt, dst), currency: dst }],
    fees,
    interest: [],
    poolAfter: snapshotPool(pool),
    issues,
    details: { rateLabel },
  };
}

function executeDepositNode(
  node: DepositNode,
  nodeStartDate: string,
  pool: Map<string, PoolBucket>,
  activeDeposits: ActiveDeposit[],
): { result: NodeExecutionResult; endDate: string } {
  const issues: ValidationIssue[] = [];
  const ccy = node.currency.trim().toUpperCase();

  const annualRate = parseDecimal(node.annualRatePercent);
  if (!annualRate || annualRate.lt(0)) {
    issues.push({
      severity: "ERROR",
      code: "INVALID_DEPOSIT_RATE",
      message: "存款年化利率不能为负数或无效数字。",
      nodeId: node.id,
    });
  } else if (annualRate.gt(50)) {
    issues.push({
      severity: "WARNING",
      code: "ABNORMAL_DEPOSIT_RATE",
      message: `存款年化利率 ${node.annualRatePercent}% 偏高，请确认输入是否正确。`,
      nodeId: node.id,
    });
  }

  const { maturityDate, monthsForMonthly12 } = resolveDepositMaturity(
    nodeStartDate,
    node.durationPreset,
    node.customDays,
    node.customMaturityDate,
  );

  if (!maturityDate) {
    issues.push({
      severity: "ERROR",
      code: "INVALID_DEPOSIT_DURATION",
      message: "请填写有效的存款期限或到期日期。",
      nodeId: node.id,
    });
  } else if (compareIsoDate(maturityDate, nodeStartDate) <= 0) {
    issues.push({
      severity: "ERROR",
      code: "MATURITY_BEFORE_START",
      message: `存款到期日（${maturityDate}）必须晚于起息日（${nodeStartDate}）。`,
      nodeId: node.id,
    });
  }

  const bucket = getBucket(pool, ccy);
  const requestedPrincipal =
    node.principalAmount && node.principalAmount.trim() !== ""
      ? parseDecimal(node.principalAmount)
      : bucket.available;

  if (!requestedPrincipal || requestedPrincipal.lte(0)) {
    issues.push({
      severity: "ERROR",
      code: "NO_AVAILABLE_BALANCE",
      message:
        node.principalAmount && node.principalAmount.trim() !== ""
          ? "存款金额必须大于 0。"
          : `当前可用 ${ccy} 余额为 0，无法存入定期。`,
      nodeId: node.id,
    });
  } else if (requestedPrincipal.gt(bucket.available)) {
    issues.push({
      severity: "ERROR",
      code: "INSUFFICIENT_BALANCE",
      message: `存款金额 ${formatCurrencyFixed(requestedPrincipal, ccy)} ${ccy} 超过当前可用余额 ${formatCurrencyFixed(bucket.available, ccy)} ${ccy}。`,
      nodeId: node.id,
    });
  }

  if (issues.some((i) => i.severity === "ERROR") || !maturityDate || !annualRate || !requestedPrincipal) {
    return {
      result: {
        nodeId: node.id,
        nodeType: "DEPOSIT",
        nodeName: node.name,
        bankName: node.bankName,
        enabled: true,
        status: "ERROR",
        startDate: nodeStartDate,
        endDate: maturityDate ?? nodeStartDate,
        durationDays: maturityDate ? Math.max(0, diffDays(nodeStartDate, maturityDate)) : 0,
        inputs: [],
        outputs: [],
        fees: [],
        interest: [],
        poolAfter: snapshotPool(pool),
        issues,
        details: {},
      },
      endDate: nodeStartDate,
    };
  }

  const principal = quantizeCurrency(requestedPrincipal, ccy);
  const durationDays = diffDays(nodeStartDate, maturityDate);
  const rateDecimal = annualRate.div(100);

  let rawInterest: Decimal;
  if (node.dayCountConvention === "MONTHLY_12") {
    if (monthsForMonthly12 !== null) {
      rawInterest = principal.times(rateDecimal).times(monthsForMonthly12).div(12);
    } else {
      issues.push({
        severity: "WARNING",
        code: "MONTHLY_12_FALLBACK",
        message: "非整月期限不支持按月/12计息，已自动改按实际天数/365计算。",
        nodeId: node.id,
      });
      rawInterest = principal.times(rateDecimal).times(durationDays).div(365);
    }
  } else if (node.dayCountConvention === "ACT_360") {
    rawInterest = principal.times(rateDecimal).times(durationDays).div(360);
  } else {
    rawInterest = principal.times(rateDecimal).times(durationDays).div(365);
  }

  const interest = quantizeCurrency(rawInterest, ccy);
  const maturityPayout = principal.plus(interest);

  bucket.available = bucket.available.minus(principal);
  bucket.locked = bucket.locked.plus(principal);

  activeDeposits.push({
    nodeId: node.id,
    nodeName: node.name,
    currency: ccy,
    principal,
    interest,
    startDate: nodeStartDate,
    maturityDate,
    released: false,
  });

  const status = issues.some((i) => i.severity === "WARNING") ? "WARNING" : "SUCCESS";

  return {
    result: {
      nodeId: node.id,
      nodeType: "DEPOSIT",
      nodeName: node.name,
      bankName: node.bankName,
      enabled: true,
      status,
      startDate: nodeStartDate,
      endDate: maturityDate,
      durationDays,
      inputs: [{ amount: formatCurrencyFixed(principal, ccy), currency: ccy }],
      outputs: [{ amount: formatCurrencyFixed(maturityPayout, ccy), currency: ccy }],
      fees: [],
      interest: [{ amount: formatCurrencyFixed(interest, ccy), currency: ccy }],
      poolAfter: snapshotPool(pool),
      issues,
      details: {
        annualRateLabel: `${node.annualRatePercent}%`,
        dayCount: node.dayCountConvention,
      },
    },
    endDate: maturityDate,
  };
}

export function executeScenario(scenario: Scenario): ScenarioExecutionResult {
  const issues: ValidationIssue[] = [];
  const pool = new Map<string, PoolBucket>();
  const activeDeposits: ActiveDeposit[] = [];
  const interestTotals = new Map<string, Decimal>();
  const feeTotals = new Map<string, Decimal>();
  const nodeResults: NodeExecutionResult[] = [];

  const cap = scenario.capital;
  const capCurrency = cap.currency.trim().toUpperCase() || "CNY";
  const capAmountRaw = parseDecimal(cap.amount);
  const capCostRate = parseDecimal(cap.annualCostRatePercent);
  const capStartValid = isValidIsoDate(cap.startDate);

  const capIssues: ValidationIssue[] = [];
  if (!capAmountRaw || capAmountRaw.lte(0)) {
    capIssues.push({
      severity: "ERROR",
      code: "INVALID_CAPITAL_AMOUNT",
      message: "初始本金金额必须大于 0。",
      nodeId: cap.id,
    });
  }
  if (!capCostRate || capCostRate.lt(0)) {
    capIssues.push({
      severity: "ERROR",
      code: "INVALID_COST_RATE",
      message: "年化资金成本率不能为空或小于 0。",
      nodeId: cap.id,
    });
  }
  if (!capStartValid) {
    capIssues.push({
      severity: "ERROR",
      code: "INVALID_START_DATE",
      message: "初始本金起始日期无效。",
      nodeId: cap.id,
    });
  }

  const capAmount = capAmountRaw && capAmountRaw.gt(0) ? quantizeCurrency(capAmountRaw, capCurrency) : new Decimal(0);
  if (capAmount.gt(0)) {
    getBucket(pool, capCurrency).available = capAmount;
  }

  const startDate = capStartValid ? cap.startDate : "2026-01-01";
  let cursorDate = startDate;
  let latestEndDate = startDate;

  issues.push(...capIssues);
  nodeResults.push({
    nodeId: cap.id,
    nodeType: "CAPITAL",
    nodeName: cap.name,
    enabled: true,
    status: capIssues.some((i) => i.severity === "ERROR") ? "ERROR" : "SUCCESS",
    startDate,
    endDate: startDate,
    durationDays: 0,
    inputs: [],
    outputs: [{ amount: formatCurrencyFixed(capAmount, capCurrency), currency: capCurrency }],
    fees: [],
    interest: [],
    poolAfter: snapshotPool(pool),
    issues: capIssues,
    details: {
      annualCostRateLabel: `${cap.annualCostRatePercent || "0"}%`,
      dayCount: cap.dayCountConvention,
    },
  });

  let haltedByError = capIssues.some((i) => i.severity === "ERROR");

  for (const node of scenario.nodes) {
    if (!node.enabled) {
      nodeResults.push({
        nodeId: node.id,
        nodeType: node.type,
        nodeName: node.name,
        bankName: node.bankName,
        enabled: false,
        status: "SKIPPED",
        startDate: cursorDate,
        endDate: cursorDate,
        durationDays: 0,
        inputs: [],
        outputs: [],
        fees: [],
        interest: [],
        poolAfter: snapshotPool(pool),
        issues: [],
        details: {},
      });
      continue;
    }

    if (haltedByError) {
      nodeResults.push({
        nodeId: node.id,
        nodeType: node.type,
        nodeName: node.name,
        bankName: node.bankName,
        enabled: true,
        status: "SKIPPED",
        startDate: cursorDate,
        endDate: cursorDate,
        durationDays: 0,
        inputs: [],
        outputs: [],
        fees: [],
        interest: [],
        poolAfter: snapshotPool(pool),
        issues: [],
        details: { skippedReason: "前序节点存在错误" },
      });
      continue;
    }

    let nodeStartDate: string;
    const dateIssues: ValidationIssue[] = [];

    if (node.dateMode === "FIXED") {
      if (!isValidIsoDate(node.fixedDate)) {
        dateIssues.push({
          severity: "ERROR",
          code: "INVALID_NODE_DATE",
          message: "节点的固定日期格式无效。",
          nodeId: node.id,
        });
        nodeStartDate = cursorDate;
      } else {
        nodeStartDate = node.fixedDate;
        if (compareIsoDate(nodeStartDate, cursorDate) < 0) {
          dateIssues.push({
            severity: "ERROR",
            code: "DATE_OVERLAP",
            message: `节点日期（${nodeStartDate}）早于前序节点结束日（${cursorDate}），不允许时间叠加。`,
            nodeId: node.id,
          });
        }
      }
    } else {
      const offset = Number.isFinite(node.offsetDays) ? Math.trunc(node.offsetDays) : 0;
      if (offset < 0) {
        dateIssues.push({
          severity: "ERROR",
          code: "NEGATIVE_OFFSET_DAYS",
          message: "间隔天数不能为负数。",
          nodeId: node.id,
        });
        nodeStartDate = cursorDate;
      } else {
        nodeStartDate = addDays(cursorDate, offset);
      }
    }

    if (dateIssues.length > 0) {
      issues.push(...dateIssues);
      nodeResults.push({
        nodeId: node.id,
        nodeType: node.type,
        nodeName: node.name,
        bankName: node.bankName,
        enabled: true,
        status: "ERROR",
        startDate: nodeStartDate,
        endDate: nodeStartDate,
        durationDays: 0,
        inputs: [],
        outputs: [],
        fees: [],
        interest: [],
        poolAfter: snapshotPool(pool),
        issues: dateIssues,
        details: {},
      });
      haltedByError = true;
      continue;
    }

    // Release any prior deposits that have matured on or before this node's start date.
    releaseMaturedDeposits(activeDeposits, pool, interestTotals, nodeStartDate);

    if (node.type === "EXCHANGE") {
      const res = executeExchangeNode(node, nodeStartDate, pool, feeTotals);
      issues.push(...res.issues);
      nodeResults.push(res);
      if (res.status === "ERROR") {
        haltedByError = true;
      } else {
        cursorDate = res.endDate;
        if (compareIsoDate(res.endDate, latestEndDate) > 0) {
          latestEndDate = res.endDate;
        }
      }
    } else {
      const { result: res, endDate } = executeDepositNode(
        node,
        nodeStartDate,
        pool,
        activeDeposits,
      );
      issues.push(...res.issues);
      nodeResults.push(res);
      if (res.status === "ERROR") {
        haltedByError = true;
      } else {
        cursorDate = endDate;
        if (compareIsoDate(endDate, latestEndDate) > 0) {
          latestEndDate = endDate;
        }
      }
    }
  }

  // Determine valuation date.
  let valuationDate = latestEndDate;
  if (scenario.valuationDateMode === "FIXED") {
    if (!isValidIsoDate(scenario.fixedValuationDate)) {
      issues.push({
        severity: "ERROR",
        code: "INVALID_VALUATION_DATE",
        message: "估值日期无效。",
      });
    } else if (compareIsoDate(scenario.fixedValuationDate, startDate) < 0) {
      issues.push({
        severity: "ERROR",
        code: "VALUATION_BEFORE_START",
        message: `估值日期（${scenario.fixedValuationDate}）不能早于初始本金起始日（${startDate}）。`,
      });
    } else {
      valuationDate = scenario.fixedValuationDate;
    }
  }

  // Release deposits matured on or before valuationDate.
  releaseMaturedDeposits(activeDeposits, pool, interestTotals, valuationDate);

  // Warn about any deposits still locked at valuationDate.
  for (const dep of activeDeposits) {
    if (!dep.released) {
      issues.push({
        severity: "WARNING",
        code: "DEPOSIT_NOT_MATURED",
        message: `定期存款「${dep.nodeName}」到期日（${dep.maturityDate}）晚于估值日（${valuationDate}），本金处于锁定状态，利息尚未到账。`,
        nodeId: dep.nodeId,
      });
    }
  }

  const totalDays = Math.max(0, diffDays(startDate, valuationDate));
  const costBasis = cap.dayCountConvention === "ACT_360" ? 360 : 365;
  const effectiveCostRate = capCostRate && capCostRate.gt(0) ? capCostRate.div(100) : new Decimal(0);
  const capitalCostDecimal =
    capAmount.gt(0) && effectiveCostRate.gt(0) && totalDays > 0
      ? quantizeCurrency(capAmount.times(effectiveCostRate).times(totalDays).div(costBasis), capCurrency)
      : new Decimal(0);

  const finalBalances = snapshotPool(pool);
  const hasErrors = issues.some((i) => i.severity === "ERROR");

  // Compute exact same-currency net profit OR single-foreign break-even rate (no guessed FX rates).
  let sameCurrencyOutcome: SameCurrencyOutcome | null = null;
  let breakEvenRate: BreakEvenRate | null = null;

  if (!hasErrors && capAmount.gt(0)) {
    const nonZero = finalBalances.filter((b) => new Decimal(b.total).gt(0));
    const foreign = nonZero.filter((b) => b.currency !== capCurrency);

    if (foreign.length === 0) {
      const finalCapBalance = nonZero.find((b) => b.currency === capCurrency);
      const finalAmountDec = finalCapBalance ? new Decimal(finalCapBalance.total) : new Decimal(0);
      const netProfitDec = quantizeCurrency(
        finalAmountDec.minus(capAmount).minus(capitalCostDecimal),
        capCurrency,
      );
      const returnRateDec = netProfitDec.div(capAmount).times(100);
      const annualizedDec =
        totalDays > 0 ? returnRateDec.times(365).div(totalDays) : null;

      sameCurrencyOutcome = {
        currency: capCurrency,
        initialAmount: formatCurrencyFixed(capAmount, capCurrency),
        finalAmount: formatCurrencyFixed(finalAmountDec, capCurrency),
        capitalCost: formatCurrencyFixed(capitalCostDecimal, capCurrency),
        netProfit: formatCurrencyFixed(netProfitDec, capCurrency),
        returnRatePercent: returnRateDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2),
        annualizedReturnPercent: annualizedDec
          ? annualizedDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2)
          : null,
      };
    } else if (foreign.length === 1) {
      const target = foreign[0];
      const targetAmountDec = new Decimal(target.total);
      const remainingCap = nonZero.find((b) => b.currency === capCurrency);
      const remainingCapDec = remainingCap ? new Decimal(remainingCap.total) : new Decimal(0);
      const requiredCapDec = capAmount.plus(capitalCostDecimal).minus(remainingCapDec);

      if (requiredCapDec.gt(0) && targetAmountDec.gt(0)) {
        const rateDec = requiredCapDec
          .div(targetAmountDec)
          .toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);
        breakEvenRate = {
          targetCurrency: target.currency,
          capitalCurrency: capCurrency,
          rate: rateDec.toFixed(4),
          targetAmount: target.total,
          requiredCapitalAmount: formatCurrencyFixed(requiredCapDec, capCurrency),
        };
      }
    }
  }

  const status: ScenarioExecutionResult["status"] = hasErrors
    ? "ERROR"
    : issues.some((i) => i.severity === "WARNING")
      ? "WARNING"
      : "SUCCESS";

  return {
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    status,
    startDate,
    valuationDate,
    totalDays,
    initialCapital: {
      amount: formatCurrencyFixed(capAmount, capCurrency),
      currency: capCurrency,
    },
    nodeResults,
    finalBalances,
    totalInterest: mapToMoneyList(interestTotals),
    totalFees: mapToMoneyList(feeTotals),
    capitalCost: {
      amount: formatCurrencyFixed(capitalCostDecimal, capCurrency),
      currency: capCurrency,
    },
    sameCurrencyOutcome,
    breakEvenRate,
    issues,
  };
}
