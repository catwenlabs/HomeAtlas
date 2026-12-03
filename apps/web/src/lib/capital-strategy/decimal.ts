import Decimal from "decimal.js";

Decimal.set({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export { Decimal };

export const CURRENCY_DECIMALS: Record<string, number> = {
  CNY: 2,
  HKD: 2,
  USD: 2,
  EUR: 2,
  GBP: 2,
  SGD: 2,
  AUD: 2,
  CAD: 2,
  CHF: 2,
  NZD: 2,
  MOP: 2,
  TWD: 2,
  JPY: 0,
  KRW: 0,
};

export const BUILTIN_CURRENCIES = [
  { code: "CNY", name: "人民币" },
  { code: "HKD", name: "港币" },
  { code: "USD", name: "美元" },
  { code: "EUR", name: "欧元" },
  { code: "GBP", name: "英镑" },
  { code: "JPY", name: "日元" },
  { code: "SGD", name: "新加坡元" },
  { code: "AUD", name: "澳元" },
  { code: "CAD", name: "加元" },
  { code: "CHF", name: "瑞士法郎" },
] as const;

export function getCurrencyDecimals(currency: string): number {
  return CURRENCY_DECIMALS[currency.toUpperCase()] ?? 2;
}

export function quantizeCurrency(value: Decimal, currency: string): Decimal {
  const decimals = getCurrencyDecimals(currency);
  return value.toDecimalPlaces(decimals, Decimal.ROUND_HALF_EVEN);
}

export function formatCurrencyFixed(value: Decimal, currency: string): string {
  const decimals = getCurrencyDecimals(currency);
  return quantizeCurrency(value, currency).toFixed(decimals);
}

export function parseDecimal(raw: string | number | null | undefined): Decimal | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  try {
    const d = new Decimal(trimmed);
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}

/** Format a decimal string with thousands separators without converting to IEEE-754 float. */
export function formatDecimalDisplay(raw: string, decimals?: number): string {
  const parsed = parseDecimal(raw);
  if (!parsed) return "—";
  const fixed =
    decimals !== undefined
      ? parsed.toDecimalPlaces(decimals, Decimal.ROUND_HALF_EVEN).toFixed(decimals)
      : parsed.toFixed();
  const negative = fixed.startsWith("-");
  const unsigned = negative ? fixed.slice(1) : fixed;
  const [intPart, fracPart] = unsigned.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${grouped}${fracPart !== undefined ? `.${fracPart}` : ""}`;
}

export function formatMoneyDisplay(amount: string, currency: string): string {
  const decimals = getCurrencyDecimals(currency);
  return `${formatDecimalDisplay(amount, decimals)} ${currency}`;
}
