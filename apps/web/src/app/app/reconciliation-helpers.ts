import type { ReconciliationFlag } from "@timotime/client";
import { RECONCILIATION_PERIOD_REGEX, type ReconciliationPeriodType } from "@timotime/contracts";

export const RECONCILIATION_PERIOD_PATTERN = RECONCILIATION_PERIOD_REGEX;

export interface WeekdayOption {
  readonly value: number;
  readonly label: string;
  readonly accusative: string;
}

export const WEEKDAY_OPTIONS: readonly WeekdayOption[] = [
  { value: 1, label: "Poniedziałek", accusative: "w poniedziałek" },
  { value: 2, label: "Wtorek", accusative: "we wtorek" },
  { value: 3, label: "Środa", accusative: "w środę" },
  { value: 4, label: "Czwartek", accusative: "w czwartek" },
  { value: 5, label: "Piątek", accusative: "w piątek" },
  { value: 6, label: "Sobota", accusative: "w sobotę" },
  { value: 7, label: "Niedziela", accusative: "w niedzielę" },
];

export const MONTH_DAY_OPTIONS: readonly number[] = Array.from({ length: 28 }, (_, index) => index + 1);

export const RECONCILIATION_FLAG_LABELS: Record<ReconciliationFlag, string> = {
  WORK_WITHOUT_TASKS: "Praca bez czasu na zadaniach",
  TASKS_OVER_WORK: "Zadania ponad czas pracy",
  ABSENCE: "Nieobecność",
};

const POLISH_MONTHS_NOMINATIVE: readonly string[] = [
  "Styczeń",
  "Luty",
  "Marzec",
  "Kwiecień",
  "Maj",
  "Czerwiec",
  "Lipiec",
  "Sierpień",
  "Wrzesień",
  "Październik",
  "Listopad",
  "Grudzień",
];

const POLISH_MONTHS_GENITIVE: readonly string[] = [
  "stycznia",
  "lutego",
  "marca",
  "kwietnia",
  "maja",
  "czerwca",
  "lipca",
  "sierpnia",
  "września",
  "października",
  "listopada",
  "grudnia",
];

function parseDateParts(dateKey: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/** Odczytuje parametr `?period=` (tydzień ISO `2026-W45` albo miesiąc `2026-11`). Zwraca `null`, gdy brak albo błędny. */
export function parseReportPeriodParam(search: string): string | null {
  const raw = new URLSearchParams(search).get("period")?.trim() ?? "";
  return RECONCILIATION_PERIOD_PATTERN.test(raw) ? raw : null;
}

/** Buduje ścieżkę URL z ustawionym albo usuniętym parametrem `?period=` i zachowanym fragmentem `#...`. */
export function buildReportPeriodUrl(
  location: { pathname: string; search: string; hash: string },
  periodKey: string | null,
): string {
  const params = new URLSearchParams(location.search);
  if (periodKey) {
    params.set("period", periodKey);
  } else {
    params.delete("period");
  }
  const query = params.toString();
  const pathname = location.pathname.startsWith("/") ? location.pathname : "/";
  const hash = location.hash.startsWith("#") ? location.hash : "";
  return `${pathname}${query ? `?${query}` : ""}${hash}`;
}

/** Klucz miesiąca (`YYYY-MM`) z daty `YYYY-MM-DD`, używany przy przejściu z tygodnia na miesiąc. */
export function monthKeyFromDate(dateKey: string): string {
  return dateKey.slice(0, 7);
}

/** Formatuje nieujemną liczbę minut (np. `0 min`, `6 h 50 min`, `8 h`). */
export function formatMinutes(totalMinutes: number): string {
  const abs = Math.abs(Math.trunc(totalMinutes));
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  if (hours > 0 && minutes > 0) return `${hours} h ${minutes} min`;
  if (hours > 0) return `${hours} h`;
  return `${minutes} min`;
}

/** Formatuje różnicę minut ze znakiem (`+1 h 30 min`, `−30 min`, `0 min`). */
export function formatSignedMinutes(differenceMinutes: number): string {
  const rounded = Math.trunc(differenceMinutes);
  if (rounded === 0) return "0 min";
  if (rounded > 0) return `+${formatMinutes(rounded)}`;
  return `−${formatMinutes(-rounded)}`;
}

/** Czytelna nazwa okresu raportu po polsku (np. „2–8 listopada 2026”, „Listopad 2026”). */
export function formatPeriodLabel(period: { type: ReconciliationPeriodType; from: string; to: string }): string {
  const from = parseDateParts(period.from);
  if (!from) return period.from;
  if (period.type === "MONTH") {
    return `${POLISH_MONTHS_NOMINATIVE[from.month - 1]} ${from.year}`;
  }
  const to = parseDateParts(period.to);
  if (!to) return period.from;
  const fromMonthName = POLISH_MONTHS_GENITIVE[from.month - 1] ?? "";
  const toMonthName = POLISH_MONTHS_GENITIVE[to.month - 1] ?? "";
  if (from.year === to.year && from.month === to.month) {
    return `${from.day}–${to.day} ${fromMonthName} ${from.year}`;
  }
  if (from.year === to.year) {
    return `${from.day} ${fromMonthName} – ${to.day} ${toMonthName} ${to.year}`;
  }
  return `${from.day} ${fromMonthName} ${from.year} – ${to.day} ${toMonthName} ${to.year}`;
}

/** Zlicza dni, w których pojawiło się co najmniej jedno oznaczenie. */
export function countMarkedDays(days: readonly { flags: readonly unknown[] }[]): number {
  return days.filter((day) => day.flags.length > 0).length;
}

/** Formatuje liczbę dni z oznaczeniami po polsku („Brak”, „1 dzień”, „3 dni”). */
export function formatMarkedDaysCount(count: number): string {
  if (count <= 0) return "Brak";
  return count === 1 ? "1 dzień" : `${count} dni`;
}
