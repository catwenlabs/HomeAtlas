import { durationPresetLabel } from "./date";
import { Decimal, formatMoneyDisplay } from "./decimal";
import type { Scenario, ScenarioComparisonItem, StrategyComparisonResult } from "./types";

export type CompareColumnKey =
  | "rank"
  | "name"
  | "path"
  | "capital"
  | "days"
  | "final"
  | "interest"
  | "fees"
  | "cost"
  | "outcome"
  | "diff";

export interface CompareColumnMeta {
  key: CompareColumnKey;
  label: string;
  align: "left" | "right";
  minWidth: number;
  maxWidth: number;
  /** Whether this column only applies when comparison.comparable is true. */
  comparableOnly?: boolean;
  /** Whether this column is locked (always shown so rows stay identifiable). */
  required?: boolean;
}

export const COMPARE_COLUMNS: readonly CompareColumnMeta[] = [
  { key: "rank", label: "排名", align: "left", minWidth: 90, maxWidth: 112 },
  { key: "name", label: "方案", align: "left", minWidth: 112, maxWidth: 190, required: true },
  { key: "path", label: "资金路径", align: "left", minWidth: 190, maxWidth: 320 },
  { key: "capital", label: "初始本金", align: "right", minWidth: 106, maxWidth: 148 },
  { key: "days", label: "占用天数", align: "right", minWidth: 76, maxWidth: 94 },
  { key: "final", label: "最终资金", align: "right", minWidth: 118, maxWidth: 175 },
  { key: "interest", label: "累计利息", align: "right", minWidth: 100, maxWidth: 155 },
  { key: "fees", label: "累计手续费", align: "right", minWidth: 94, maxWidth: 145 },
  { key: "cost", label: "资金成本", align: "right", minWidth: 94, maxWidth: 145 },
  { key: "outcome", label: "净收益 / 保本汇率", align: "right", minWidth: 148, maxWidth: 215 },
  {
    key: "diff",
    label: "较最优差额",
    align: "right",
    minWidth: 102,
    maxWidth: 148,
    comparableOnly: true,
  },
];

export const DEFAULT_VISIBLE_COMPARE_COLUMNS: CompareColumnKey[] = COMPARE_COLUMNS.map(
  (c) => c.key,
);

export const COMPACT_VISIBLE_COMPARE_COLUMNS: CompareColumnKey[] = [
  "rank",
  "name",
  "path",
  "days",
  "final",
  "outcome",
  "diff",
];

export function formatScenarioPathSteps(scenario: Scenario | undefined): string[] {
  if (!scenario) return ["—"];
  const enabledNodes = scenario.nodes.filter((n) => n.enabled);
  if (enabledNodes.length === 0) {
    return [`仅持有 ${scenario.capital.currency}`];
  }
  return enabledNodes.map((node) => {
    const bank = node.bankName?.trim();
    const prefix = bank ? `${bank} ` : "";
    if (node.type === "EXCHANGE") {
      return `${prefix}${node.sourceCurrency}→${node.targetCurrency}`;
    }
    const duration = durationPresetLabel(node.durationPreset, node.customDays).replace(/\s+/g, "");
    return `${prefix}${node.currency}定存(${duration}·${node.annualRatePercent}%)`;
  });
}

export function formatScenarioPath(scenario: Scenario | undefined): string {
  return formatScenarioPathSteps(scenario).join(" → ");
}

export interface CompareShareImageOptions {
  strategyName: string;
  strategyDescription?: string;
  comparison: StrategyComparisonResult;
  scenarios?: Scenario[];
  visibleColumns?: CompareColumnKey[];
  includeChart?: boolean;
}

interface CellSpec {
  lines: string[];
  color: string;
  fontWeight?: "400" | "500" | "600" | "700";
  fontSize?: number;
  /** Optional token-based wrapping for step chains like A → B → C. */
  stepTokens?: string[];
  badge?: {
    label: string;
    bg: string;
    text: string;
    border?: string;
    highlight?: boolean;
  };
}

const FONT_FAMILY =
  'ui-sans-serif, system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

const COLORS = {
  ink: "#12211c",
  inkMuted: "rgba(18, 33, 28, 0.58)",
  inkSoft: "rgba(18, 33, 28, 0.42)",
  border: "rgba(18, 33, 28, 0.08)",
  rowDivider: "rgba(18, 33, 28, 0.06)",
  tableHeaderBg: "#f4f6f3",
  winnerRowBg: "rgba(16, 185, 129, 0.065)",
  emerald: "#047857",
  emeraldLightBg: "#ecfdf5",
  emeraldBorder: "#a7f3d0",
  amber: "#b45309",
  red: "#dc2626",
  redBg: "#fef2f2",
  redBorder: "#fecaca",
  slateBg: "#f1f5f9",
  slateText: "#475569",
  white: "#ffffff",
};

function makeFont(size: number, weight: string = "400"): string {
  return `${weight} ${size}px ${FONT_FAMILY}`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number | { tl: number; tr: number; br: number; bl: number },
): void {
  const rad = typeof r === "number" ? { tl: r, tr: r, br: r, bl: r } : r;
  ctx.beginPath();
  ctx.moveTo(x + rad.tl, y);
  ctx.lineTo(x + w - rad.tr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad.tr);
  ctx.lineTo(x + w, y + h - rad.br);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad.br, y + h);
  ctx.lineTo(x + rad.bl, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad.bl);
  ctx.lineTo(x, y + rad.tl);
  ctx.quadraticCurveTo(x, y, x + rad.tl, y);
  ctx.closePath();
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!text) return ["—"];
  if (ctx.measureText(text).width <= maxWidth) return [text];

  const lines: string[] = [];
  let current = "";
  for (const ch of Array.from(text)) {
    const next = current + ch;
    if (current && ctx.measureText(next).width > maxWidth) {
      lines.push(current);
      current = ch;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function wrapStepTokens(
  ctx: CanvasRenderingContext2D,
  steps: string[],
  maxWidth: number,
): string[] {
  if (steps.length === 0) return ["—"];
  const sep = " → ";
  const lines: string[] = [];
  let current = "";

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const candidate = current ? `${current}${sep}${step}` : step;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else if (!current) {
      // Single step wider than maxWidth: wrap characters
      const broken = wrapText(ctx, step, maxWidth);
      lines.push(...broken.slice(0, -1));
      current = broken[broken.length - 1] ?? "";
    } else {
      lines.push(`${current} →`);
      if (ctx.measureText(step).width <= maxWidth) {
        current = step;
      } else {
        const broken = wrapText(ctx, step, maxWidth);
        lines.push(...broken.slice(0, -1));
        current = broken[broken.length - 1] ?? "";
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function resolveColumns(
  comparable: boolean,
  visibleColumns?: CompareColumnKey[],
): CompareColumnMeta[] {
  const allowed = visibleColumns ? new Set<CompareColumnKey>(visibleColumns) : null;
  const cols = COMPARE_COLUMNS.filter((col) => {
    if (col.comparableOnly && !comparable) return false;
    if (allowed && !allowed.has(col.key)) return false;
    return true;
  });
  if (cols.length > 0) return cols;
  return COMPARE_COLUMNS.filter((c) => c.key === "name");
}

function buildRowCells(
  item: ScenarioComparisonItem,
  comparison: StrategyComparisonResult,
  scenario: Scenario | undefined,
): Record<CompareColumnKey, CellSpec> {
  const res = item.result;

  let rankCell: CellSpec;
  if (item.rank === 1) {
    rankCell = {
      lines: [],
      color: COLORS.emerald,
      badge: {
        label: "★ #1 最优",
        bg: COLORS.emeraldLightBg,
        text: COLORS.emerald,
        border: COLORS.emeraldBorder,
        highlight: true,
      },
    };
  } else if (item.rank) {
    rankCell = {
      lines: [],
      color: COLORS.slateText,
      badge: {
        label: `#${item.rank}`,
        bg: COLORS.slateBg,
        text: COLORS.slateText,
      },
    };
  } else if (!item.enabled) {
    rankCell = {
      lines: [],
      color: COLORS.slateText,
      badge: {
        label: "已停用",
        bg: COLORS.slateBg,
        text: COLORS.slateText,
      },
    };
  } else if (res.status === "ERROR") {
    rankCell = {
      lines: [],
      color: COLORS.red,
      badge: {
        label: "有错误",
        bg: COLORS.redBg,
        text: COLORS.red,
        border: COLORS.redBorder,
      },
    };
  } else {
    rankCell = { lines: ["—"], color: COLORS.inkSoft };
  }

  const finalLines =
    res.finalBalances.length > 0
      ? res.finalBalances.map((b) => formatMoneyDisplay(b.total, b.currency))
      : ["—"];

  const interestLines =
    res.totalInterest.length > 0
      ? res.totalInterest.map((m) => `+${formatMoneyDisplay(m.amount, m.currency)}`)
      : ["0"];

  const feeLines =
    res.totalFees.length > 0
      ? res.totalFees.map((m) => `-${formatMoneyDisplay(m.amount, m.currency)}`)
      : ["0"];

  let outcomeCell: CellSpec;
  if (res.sameCurrencyOutcome) {
    const positive = new Decimal(res.sameCurrencyOutcome.netProfit).gte(0);
    outcomeCell = {
      lines: [
        `净收益 ${formatMoneyDisplay(
          res.sameCurrencyOutcome.netProfit,
          res.sameCurrencyOutcome.currency,
        )}`,
      ],
      color: positive ? COLORS.emerald : COLORS.red,
      fontWeight: "600",
      fontSize: 12.5,
    };
  } else if (res.breakEvenRate) {
    outcomeCell = {
      lines: [
        `保本 1 ${res.breakEvenRate.targetCurrency} = ${res.breakEvenRate.rate} ${res.breakEvenRate.capitalCurrency}`,
      ],
      color: COLORS.inkMuted,
      fontWeight: "500",
      fontSize: 12,
    };
  } else {
    outcomeCell = { lines: ["—"], color: COLORS.inkSoft, fontSize: 12.5 };
  }

  let diffCell: CellSpec = { lines: ["—"], color: COLORS.inkSoft, fontSize: 12.5 };
  if (item.diffFromBest && comparison.comparableCurrency) {
    if (new Decimal(item.diffFromBest).eq(0)) {
      diffCell = {
        lines: ["基准"],
        color: COLORS.emerald,
        fontWeight: "600",
        fontSize: 12.5,
      };
    } else {
      diffCell = {
        lines: [formatMoneyDisplay(item.diffFromBest, comparison.comparableCurrency)],
        color: COLORS.red,
        fontWeight: "500",
        fontSize: 12.5,
      };
    }
  }

  const pathSteps = formatScenarioPathSteps(scenario);

  return {
    rank: rankCell,
    name: {
      lines: [item.scenarioName],
      color: COLORS.ink,
      fontWeight: item.rank === 1 ? "700" : "600",
      fontSize: 13.5,
    },
    path: {
      lines: [pathSteps.join(" → ")],
      stepTokens: pathSteps,
      color: COLORS.inkMuted,
      fontWeight: "400",
      fontSize: 12,
    },
    capital: {
      lines: [formatMoneyDisplay(res.initialCapital.amount, res.initialCapital.currency)],
      color: COLORS.inkMuted,
      fontSize: 13,
    },
    days: {
      lines: [`${res.totalDays} 天`],
      color: COLORS.inkMuted,
      fontSize: 13,
    },
    final: {
      lines: finalLines,
      color: COLORS.ink,
      fontWeight: "600",
      fontSize: 13,
    },
    interest: {
      lines: interestLines,
      color: res.totalInterest.length > 0 ? COLORS.emerald : COLORS.inkSoft,
      fontWeight: res.totalInterest.length > 0 ? "500" : "400",
      fontSize: 13,
    },
    fees: {
      lines: feeLines,
      color: res.totalFees.length > 0 ? COLORS.amber : COLORS.inkSoft,
      fontWeight: res.totalFees.length > 0 ? "500" : "400",
      fontSize: 13,
    },
    cost: {
      lines: [formatMoneyDisplay(res.capitalCost.amount, res.capitalCost.currency)],
      color: COLORS.inkMuted,
      fontSize: 13,
    },
    outcome: outcomeCell,
    diff: diffCell,
  };
}

function formatTodayStamp(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function renderCompareShareCanvas(options: CompareShareImageOptions): HTMLCanvasElement {
  const {
    strategyName,
    strategyDescription,
    comparison,
    scenarios,
    visibleColumns,
    includeChart = true,
  } = options;
  const dpr = 2;

  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  if (!mctx) {
    throw new Error("浏览器不支持 Canvas 2D 渲染");
  }

  const scenarioMap = new Map((scenarios ?? []).map((sc) => [sc.id, sc]));
  const columns = resolveColumns(comparison.comparable, visibleColumns);
  const rows = comparison.items.map((item) => ({
    item,
    cells: buildRowCells(item, comparison, scenarioMap.get(item.scenarioId)),
  }));

  const cellPadX = 16;
  const naturalWidths = columns.map((col) => {
    mctx.font = makeFont(12, "600");
    let needed = mctx.measureText(col.label).width + cellPadX * 2;
    for (const row of rows) {
      const cell = row.cells[col.key];
      if (!cell) continue;
      if (cell.badge) {
        mctx.font = makeFont(12, "600");
        needed = Math.max(needed, mctx.measureText(cell.badge.label).width + 22 + cellPadX * 2);
      } else {
        mctx.font = makeFont(cell.fontSize ?? 13, cell.fontWeight ?? "400");
        for (const line of cell.lines) {
          needed = Math.max(needed, mctx.measureText(line).width + cellPadX * 2 + 4);
        }
      }
    }
    return Math.max(col.minWidth, Math.ceil(needed));
  });

  // Prefer single-line rendering whenever total width fits within a generous budget;
  // only shrink long text columns (path -> name -> outcome) when many columns overflow.
  const MAX_TABLE_WIDTH = 1520;
  const colWidths = [...naturalWidths];
  let tableWidth = colWidths.reduce((sum, w) => sum + w, 0);

  if (tableWidth > MAX_TABLE_WIDTH) {
    const shrinkOrder: Array<{ key: CompareColumnKey; floor: number }> = [
      { key: "path", floor: 240 },
      { key: "name", floor: 130 },
      { key: "outcome", floor: 165 },
    ];
    let excess = tableWidth - MAX_TABLE_WIDTH;
    for (const target of shrinkOrder) {
      if (excess <= 0) break;
      const idx = columns.findIndex((c) => c.key === target.key);
      if (idx === -1) continue;
      const shrinkable = Math.max(0, colWidths[idx] - target.floor);
      if (shrinkable <= 0) continue;
      const cut = Math.min(shrinkable, excess);
      colWidths[idx] -= cut;
      excess -= cut;
    }
    tableWidth = colWidths.reduce((sum, w) => sum + w, 0);
  }

  const outerPad = 36;
  const cardPadX = 28;
  const cardWidth = Math.max(tableWidth + cardPadX * 2, 720);
  const canvasWidth = cardWidth + outerPad * 2;

  // Distribute any extra width to the table columns if cardWidth > tableWidth + 2*cardPadX
  const extraTableWidth = cardWidth - cardPadX * 2 - tableWidth;
  if (extraTableWidth > 0) {
    const perCol = extraTableWidth / colWidths.length;
    for (let i = 0; i < colWidths.length; i += 1) {
      colWidths[i] += perCol;
    }
  }
  const finalTableWidth = colWidths.reduce((sum, w) => sum + w, 0);

  // Pre-wrap text lines and compute each row height
  const lineHeight = 19;
  const rowPadY = 14;
  const wrappedRows = rows.map((row) => {
    const wrappedCells: Partial<Record<CompareColumnKey, { cell: CellSpec; lines: string[] }>> = {};
    let maxLines = 1;
    columns.forEach((col, colIdx) => {
      const cell = row.cells[col.key];
      const maxTextW = Math.max(40, colWidths[colIdx] - cellPadX * 2);
      if (cell.badge) {
        wrappedCells[col.key] = { cell, lines: [] };
      } else {
        mctx.font = makeFont(cell.fontSize ?? 13, cell.fontWeight ?? "400");
        const allLines: string[] = [];
        if (cell.stepTokens) {
          allLines.push(...wrapStepTokens(mctx, cell.stepTokens, maxTextW));
        } else {
          for (const rawLine of cell.lines) {
            allLines.push(...wrapText(mctx, rawLine, maxTextW));
          }
        }
        wrappedCells[col.key] = { cell, lines: allLines };
        maxLines = Math.max(maxLines, allLines.length);
      }
    });
    const height = Math.max(48, maxLines * lineHeight + rowPadY * 2);
    return { item: row.item, cells: wrappedCells, height };
  });

  // Chart data (ranked items when >= 2)
  const chartItems =
    includeChart && comparison.comparable && comparison.comparableCurrency
      ? comparison.items
          .filter((item) => item.rank !== null)
          .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))
          .map((item) => {
            const rawStr =
              comparison.comparableMetric === "NET_PROFIT" && item.result.sameCurrencyOutcome
                ? item.result.sameCurrencyOutcome.netProfit
                : (item.result.finalBalances.find(
                    (b) => b.currency === comparison.comparableCurrency,
                  )?.total ?? "0");
            return {
              rank: item.rank ?? 99,
              name: item.scenarioName,
              rawStr,
              value: Number(rawStr),
            };
          })
      : [];

  const winner = comparison.items.find((item) => item.rank === 1) ?? null;

  // Measure vertical sections
  const hasDesc = Boolean(strategyDescription && strategyDescription.trim().length > 0);
  const headerHeight = hasDesc ? 148 : 124;
  const winnerStripHeight = winner ? 56 : 0;
  const winnerStripGap = winner ? 20 : 0;
  const tableHeaderHeight = 42;
  const tableBodyHeight = wrappedRows.reduce((sum, r) => sum + r.height, 0);
  const tableTotalHeight = tableHeaderHeight + tableBodyHeight;

  const hasChart = chartItems.length >= 2 && Boolean(comparison.comparableCurrency);
  const chartRowHeight = 36;
  const chartSectionHeight = hasChart ? 48 + chartItems.length * chartRowHeight + 16 : 0;
  const chartGap = hasChart ? 24 : 0;

  const footerHeight = 52;
  const topBodyPad = 24;
  const bottomBodyPad = 12;

  const cardHeight =
    headerHeight +
    topBodyPad +
    winnerStripHeight +
    winnerStripGap +
    tableTotalHeight +
    chartGap +
    chartSectionHeight +
    bottomBodyPad +
    footerHeight;

  const canvasHeight = cardHeight + outerPad * 2;

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(canvasWidth * dpr);
  canvas.height = Math.round(canvasHeight * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("无法创建 Canvas 2D 上下文");
  }
  ctx.scale(dpr, dpr);

  // 1. Outer ambient background
  const bgGrad = ctx.createLinearGradient(0, 0, canvasWidth, canvasHeight);
  bgGrad.addColorStop(0, "#f3f7f4");
  bgGrad.addColorStop(0.55, "#eef3f0");
  bgGrad.addColorStop(1, "#f6f8f6");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const glow1 = ctx.createRadialGradient(
    canvasWidth * 0.12,
    0,
    10,
    canvasWidth * 0.12,
    0,
    canvasWidth * 0.45,
  );
  glow1.addColorStop(0, "rgba(16, 185, 129, 0.14)");
  glow1.addColorStop(1, "rgba(16, 185, 129, 0)");
  ctx.fillStyle = glow1;
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const glow2 = ctx.createRadialGradient(
    canvasWidth * 0.9,
    canvasHeight * 0.1,
    10,
    canvasWidth * 0.9,
    canvasHeight * 0.1,
    canvasWidth * 0.35,
  );
  glow2.addColorStop(0, "rgba(14, 165, 233, 0.09)");
  glow2.addColorStop(1, "rgba(14, 165, 233, 0)");
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  // 2. Main white card with soft drop shadow
  const cardX = outerPad;
  const cardY = outerPad;
  ctx.save();
  ctx.shadowColor = "rgba(18, 33, 28, 0.12)";
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;
  drawRoundedRect(ctx, cardX, cardY, cardWidth, cardHeight, 20);
  ctx.fillStyle = COLORS.white;
  ctx.fill();
  ctx.restore();

  // Clip inside card for crisp header & rounded corners
  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardWidth, cardHeight, 20);
  ctx.clip();

  // 3. Header Band (Deep Emerald Gradient)
  const headerGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardWidth, cardY + headerHeight);
  headerGrad.addColorStop(0, "#064e3b");
  headerGrad.addColorStop(0.55, "#047857");
  headerGrad.addColorStop(1, "#0f766e");
  ctx.fillStyle = headerGrad;
  ctx.fillRect(cardX, cardY, cardWidth, headerHeight);

  // Subtle decorative arcs inside header
  ctx.save();
  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  ctx.beginPath();
  ctx.arc(cardX + cardWidth - 60, cardY + 12, 110, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cardX + cardWidth - 190, cardY + headerHeight + 25, 90, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Brand tag & date stamp
  const headerLeft = cardX + cardPadX;
  const headerRight = cardX + cardWidth - cardPadX;
  const todayStr = formatTodayStamp();

  ctx.font = makeFont(11.5, "600");
  const brandLabel = "HomeAtlas · 资金策略实验室";
  const brandW = ctx.measureText(brandLabel).width + 20;
  drawRoundedRect(ctx, headerLeft, cardY + 22, brandW, 24, 12);
  ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
  ctx.fill();
  ctx.fillStyle = "#ecfdf5";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(brandLabel, headerLeft + 10, cardY + 34);

  ctx.font = makeFont(12, "500");
  ctx.fillStyle = "rgba(236, 253, 245, 0.8)";
  ctx.textAlign = "right";
  ctx.fillText(`生成日期 ${todayStr}`, headerRight, cardY + 34);

  // Strategy Title
  ctx.font = makeFont(22, "700");
  ctx.fillStyle = COLORS.white;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const titleText = `${strategyName || "资金策略"} · 多方案对比`;
  ctx.fillText(titleText, headerLeft, cardY + 72);

  // Subtitle / metric badge
  const metricText = comparison.comparable
    ? `对比指标：${
        comparison.comparableMetric === "NET_PROFIT" ? "同币种净收益" : "最终资金"
      }（${comparison.comparableCurrency}）`
    : comparison.reason || "多方案并排展示";

  if (hasDesc && strategyDescription) {
    ctx.font = makeFont(12.5, "400");
    ctx.fillStyle = "rgba(236, 253, 245, 0.82)";
    ctx.fillText(strategyDescription.trim(), headerLeft, cardY + 100);
  }

  ctx.font = makeFont(12, "600");
  const metricW = ctx.measureText(metricText).width + 20;
  const metricY = hasDesc ? cardY + 114 : cardY + 90;
  drawRoundedRect(ctx, headerLeft, metricY, metricW, 24, 12);
  ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
  ctx.fill();
  ctx.fillStyle = COLORS.white;
  ctx.fillText(metricText, headerLeft + 10, metricY + 12);

  let cursorY = cardY + headerHeight + topBodyPad;

  // 4. Winner Highlight Strip
  if (winner) {
    const stripX = cardX + cardPadX;
    const stripW = finalTableWidth;
    drawRoundedRect(ctx, stripX, cursorY, stripW, winnerStripHeight, 12);
    ctx.fillStyle = COLORS.emeraldLightBg;
    ctx.fill();
    ctx.strokeStyle = COLORS.emeraldBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Left badge & name
    ctx.font = makeFont(13.5, "700");
    ctx.fillStyle = COLORS.emerald;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const winnerTitle = `★ 最优方案：${winner.scenarioName}`;
    ctx.fillText(winnerTitle, stripX + 18, cursorY + winnerStripHeight / 2);

    // Right key KPI summary
    const wRes = winner.result;
    const summaryParts: string[] = [];
    if (wRes.sameCurrencyOutcome) {
      summaryParts.push(
        `净收益 ${formatMoneyDisplay(
          wRes.sameCurrencyOutcome.netProfit,
          wRes.sameCurrencyOutcome.currency,
        )}`,
      );
    }
    if (wRes.finalBalances.length > 0) {
      summaryParts.push(
        `最终资金 ${wRes.finalBalances
          .map((b) => formatMoneyDisplay(b.total, b.currency))
          .join(" / ")}`,
      );
    }
    summaryParts.push(`占用 ${wRes.totalDays} 天`);

    ctx.font = makeFont(13, "600");
    ctx.fillStyle = COLORS.ink;
    ctx.textAlign = "right";
    ctx.fillText(summaryParts.join("   ·   "), stripX + stripW - 18, cursorY + winnerStripHeight / 2);

    cursorY += winnerStripHeight + winnerStripGap;
  }

  // 5. Comparison Table
  const tableX = cardX + cardPadX;
  const tableY = cursorY;

  ctx.save();
  drawRoundedRect(ctx, tableX, tableY, finalTableWidth, tableTotalHeight, 12);
  ctx.clip();

  // Table header row
  ctx.fillStyle = COLORS.tableHeaderBg;
  ctx.fillRect(tableX, tableY, finalTableWidth, tableHeaderHeight);

  let colX = tableX;
  ctx.font = makeFont(12, "600");
  ctx.fillStyle = COLORS.inkMuted;
  ctx.textBaseline = "middle";
  columns.forEach((col, i) => {
    const w = colWidths[i];
    ctx.textAlign = col.align;
    const tx = col.align === "right" ? colX + w - cellPadX : colX + cellPadX;
    ctx.fillText(col.label, tx, tableY + tableHeaderHeight / 2);
    colX += w;
  });

  // Header bottom divider
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(tableX, tableY + tableHeaderHeight);
  ctx.lineTo(tableX + finalTableWidth, tableY + tableHeaderHeight);
  ctx.stroke();

  // Table rows
  let rowY = tableY + tableHeaderHeight;
  wrappedRows.forEach((row, rowIdx) => {
    if (row.item.rank === 1) {
      ctx.fillStyle = COLORS.winnerRowBg;
      ctx.fillRect(tableX, rowY, finalTableWidth, row.height);
    } else if (rowIdx % 2 === 1) {
      ctx.fillStyle = "rgba(244, 246, 243, 0.35)";
      ctx.fillRect(tableX, rowY, finalTableWidth, row.height);
    }

    let cx = tableX;
    columns.forEach((col, colIdx) => {
      const w = colWidths[colIdx];
      const wrapped = row.cells[col.key];
      if (!wrapped) {
        cx += w;
        return;
      }
      const cell = wrapped.cell;

      if (cell.badge) {
        ctx.font = makeFont(11.5, "600");
        const bw = ctx.measureText(cell.badge.label).width + 18;
        const bh = 24;
        const bx = cx + cellPadX;
        const by = rowY + (row.height - bh) / 2;
        drawRoundedRect(ctx, bx, by, bw, bh, 12);
        ctx.fillStyle = cell.badge.bg;
        ctx.fill();
        if (cell.badge.border) {
          ctx.strokeStyle = cell.badge.border;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        ctx.fillStyle = cell.badge.text;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(cell.badge.label, bx + 9, by + bh / 2);
      } else {
        ctx.font = makeFont(cell.fontSize ?? 13, cell.fontWeight ?? "400");
        ctx.fillStyle = cell.color;
        ctx.textAlign = col.align;
        ctx.textBaseline = "middle";
        const tx = col.align === "right" ? cx + w - cellPadX : cx + cellPadX;
        const blockH = wrapped.lines.length * lineHeight;
        const startY = rowY + (row.height - blockH) / 2 + lineHeight / 2;
        wrapped.lines.forEach((line, lineIdx) => {
          ctx.fillText(line, tx, startY + lineIdx * lineHeight);
        });
      }

      cx += w;
    });

    rowY += row.height;
    if (rowIdx < wrappedRows.length - 1) {
      ctx.strokeStyle = COLORS.rowDivider;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(tableX, rowY);
      ctx.lineTo(tableX + finalTableWidth, rowY);
      ctx.stroke();
    }
  });

  ctx.restore();

  // Stroke table outer border
  drawRoundedRect(ctx, tableX, tableY, finalTableWidth, tableTotalHeight, 12);
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  cursorY += tableTotalHeight;

  // 6. Horizontal Comparison Bar Chart
  if (hasChart && comparison.comparableCurrency) {
    cursorY += chartGap;
    const chartX = tableX;
    const chartW = finalTableWidth;

    drawRoundedRect(ctx, chartX, cursorY, chartW, chartSectionHeight, 12);
    ctx.fillStyle = "#fafcfb";
    ctx.fill();
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    const chartTitle =
      comparison.comparableMetric === "NET_PROFIT"
        ? `净收益直观对比（${comparison.comparableCurrency}）`
        : `最终资金直观对比（${comparison.comparableCurrency}）`;

    ctx.font = makeFont(13, "600");
    ctx.fillStyle = COLORS.ink;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(chartTitle, chartX + 18, cursorY + 24);

    const maxAbs = Math.max(...chartItems.map((c) => Math.abs(c.value)), 1);
    const labelColW = Math.min(200, chartW * 0.24);
    const valueColW = 165;
    const barTrackX = chartX + 18 + labelColW + 12;
    const barTrackW = Math.max(120, chartW - 36 - labelColW - 12 - valueColW - 14);

    chartItems.forEach((entry, idx) => {
      const y = cursorY + 48 + idx * chartRowHeight;
      const midY = y + chartRowHeight / 2;

      ctx.font = makeFont(12.5, entry.rank === 1 ? "600" : "400");
      ctx.fillStyle = entry.rank === 1 ? COLORS.ink : COLORS.inkMuted;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const label = entry.name.length > 14 ? `${entry.name.slice(0, 13)}…` : entry.name;
      ctx.fillText(`#${entry.rank}  ${label}`, chartX + 18, midY);

      const barH = 14;
      const barY = midY - barH / 2;
      drawRoundedRect(ctx, barTrackX, barY, barTrackW, barH, 7);
      ctx.fillStyle = "rgba(18, 33, 28, 0.06)";
      ctx.fill();

      const ratio = Math.max(0.03, Math.abs(entry.value) / maxAbs);
      const fillW = Math.max(10, barTrackW * ratio);
      drawRoundedRect(ctx, barTrackX, barY, fillW, barH, 7);
      if (entry.value < 0) {
        ctx.fillStyle = "#ef4444";
      } else if (entry.rank === 1) {
        const barGrad = ctx.createLinearGradient(barTrackX, barY, barTrackX + fillW, barY);
        barGrad.addColorStop(0, "#059669");
        barGrad.addColorStop(1, "#10b981");
        ctx.fillStyle = barGrad;
      } else {
        ctx.fillStyle = "#94a3b8";
      }
      ctx.fill();

      ctx.font = makeFont(12.5, entry.rank === 1 ? "700" : "500");
      ctx.fillStyle =
        entry.value < 0 ? COLORS.red : entry.rank === 1 ? COLORS.emerald : COLORS.ink;
      ctx.textAlign = "right";
      ctx.fillText(
        formatMoneyDisplay(entry.rawStr, comparison.comparableCurrency!),
        chartX + chartW - 18,
        midY,
      );
    });

    cursorY += chartSectionHeight;
  }

  // 7. Footer
  const footerY = cardY + cardHeight - footerHeight;
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cardX + cardPadX, footerY);
  ctx.lineTo(cardX + cardWidth - cardPadX, footerY);
  ctx.stroke();

  ctx.font = makeFont(11.5, "400");
  ctx.fillStyle = COLORS.inkSoft;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("模拟测算结果仅供参考，不构成投资建议", cardX + cardPadX, footerY + footerHeight / 2);

  ctx.font = makeFont(11.5, "600");
  ctx.fillStyle = COLORS.inkMuted;
  ctx.textAlign = "right";
  ctx.fillText("HomeAtlas", cardX + cardWidth - cardPadX, footerY + footerHeight / 2);

  ctx.restore();

  // Outer card crisp border
  drawRoundedRect(ctx, cardX, cardY, cardWidth, cardHeight, 20);
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  return canvas;
}

export function exportCompareSharePng(options: CompareShareImageOptions): Promise<Blob> {
  const canvas = renderCompareShareCanvas(options);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("生成图片失败"));
        return;
      }
      resolve(blob);
    }, "image/png");
  });
}

export function buildCompareShareFilename(strategyName: string): string {
  const safeName = (strategyName || "资金策略").replace(/[\\/:*?"<>|]/g, "_");
  return `${safeName}-方案对比-${formatTodayStamp()}.png`;
}

export function triggerPngBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyPngBlob(blob: Blob): Promise<boolean> {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== "function" ||
    typeof ClipboardItem === "undefined"
  ) {
    return false;
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  return true;
}

export async function downloadCompareShareImage(options: CompareShareImageOptions): Promise<void> {
  const blob = await exportCompareSharePng(options);
  triggerPngBlobDownload(blob, buildCompareShareFilename(options.strategyName));
}

export async function copyCompareShareImage(options: CompareShareImageOptions): Promise<boolean> {
  const blob = await exportCompareSharePng(options);
  return copyPngBlob(blob);
}
