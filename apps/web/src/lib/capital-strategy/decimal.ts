import Decimal from "decimal.js";

Decimal.set({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export { Decimal };

const currencyDecimalsRegistry = new Map<string, number>();

export function syncCurrencyDecimals(
  currencies: ReadonlyArray<{ code: string; decimal_places: number }>,
): void {
  for (const item of currencies) {
    currencyDecimalsRegistry.set(item.code.toUpperCase(), item.decimal_places);
  }
}

export function getCurrencyDecimals(currency: string): number {
  return currencyDecimalsRegistry.get(currency.toUpperCase()) ?? 2;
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
