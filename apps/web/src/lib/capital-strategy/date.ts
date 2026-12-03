import type { DepositDurationPreset } from "./types";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(value: string | null | undefined): value is string {
  if (!value || !ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function toUtcDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fromUtcDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDays(isoDate: string, days: number): string {
  const dt = toUtcDate(isoDate);
  dt.setUTCDate(dt.getUTCDate() + days);
  return fromUtcDate(dt);
}

/** Add calendar months with month-end clamping (e.g. Jan 31 + 1M -> Feb 28/29). */
export function addMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const targetMonthIndex = m - 1 + months;
  const targetYear = y + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, lastDayOfTargetMonth);
  return fromUtcDate(new Date(Date.UTC(targetYear, normalizedMonth, clampedDay)));
}

export function diffDays(startIso: string, endIso: string): number {
  const msPerDay = 86_400_000;
  return Math.round((toUtcDate(endIso).getTime() - toUtcDate(startIso).getTime()) / msPerDay);
}

export function compareIsoDate(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function resolveDepositMaturity(
  startDate: string,
  preset: DepositDurationPreset,
  customDays?: number,
  customMaturityDate?: string,
): { maturityDate: string | null; monthsForMonthly12: number | null } {
  switch (preset) {
    case "7D":
      return { maturityDate: addDays(startDate, 7), monthsForMonthly12: null };
    case "14D":
      return { maturityDate: addDays(startDate, 14), monthsForMonthly12: null };
    case "1M":
      return { maturityDate: addMonths(startDate, 1), monthsForMonthly12: 1 };
    case "3M":
      return { maturityDate: addMonths(startDate, 3), monthsForMonthly12: 3 };
    case "6M":
      return { maturityDate: addMonths(startDate, 6), monthsForMonthly12: 6 };
    case "1Y":
      return { maturityDate: addMonths(startDate, 12), monthsForMonthly12: 12 };
    case "CUSTOM_DAYS": {
      if (!customDays || !Number.isInteger(customDays) || customDays <= 0) {
        return { maturityDate: null, monthsForMonthly12: null };
      }
      return { maturityDate: addDays(startDate, customDays), monthsForMonthly12: null };
    }
    case "CUSTOM_DATE": {
      if (!isValidIsoDate(customMaturityDate)) {
        return { maturityDate: null, monthsForMonthly12: null };
      }
      return { maturityDate: customMaturityDate, monthsForMonthly12: null };
    }
  }
}

export function durationPresetLabel(
  preset: DepositDurationPreset,
  customDays?: number,
): string {
  switch (preset) {
    case "7D":
      return "7 天";
    case "14D":
      return "14 天";
    case "1M":
      return "1 个月";
    case "3M":
      return "3 个月";
    case "6M":
      return "6 个月";
    case "1Y":
      return "1 年";
    case "CUSTOM_DAYS":
      return customDays ? `${customDays} 天` : "自定义天数";
    case "CUSTOM_DATE":
      return "指定到期日";
  }
}
