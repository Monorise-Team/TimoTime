/**
 * Wspólny opis tabeli raportu dla plików CSV, XLSX i PDF.
 *
 * Moduł nie importuje `server-only`, żeby testy jednostkowe działały bez środowiska Next.js.
 */
import type { ReconciliationPeriodType } from "@timotime/contracts";
import { parseLocalDate } from "./reminders-rules";

export type ReportColumnType = "text" | "value" | "date" | "minutes" | "count" | "flag";

export interface ReportColumn {
  readonly label: string;
  readonly type: ReportColumnType;
}

export type ReportCell = string | number | boolean | null;

export interface ReportTable {
  readonly title: string;
  readonly subtitle: string;
  /** Nazwa pliku bez rozszerzenia (np. `czas-pracy-2026-11`). */
  readonly fileName: string;
  readonly columns: readonly ReportColumn[];
  readonly rows: readonly (readonly ReportCell[])[];
}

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

/** Formatuje liczbę minut jako godziny i minuty (np. `7:30`, `0:00`, `-1:30`, `160:00`). */
export function formatMinutesClock(minutes: number): string {
  const truncated = Math.trunc(minutes);
  const sign = truncated < 0 ? "-" : "";
  const abs = Math.abs(truncated);
  const hours = Math.floor(abs / 60);
  const rest = abs % 60;
  return `${sign}${hours}:${String(rest).padStart(2, "0")}`;
}

/** Etykieta miesiąca po polsku z wielkiej litery (np. `Listopad 2026`). */
export function formatMonthPeriodLabel(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return monthKey;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const name = POLISH_MONTHS_NOMINATIVE[month - 1];
  return name ? `${name} ${year}` : monthKey;
}

/** Etykieta okresu raportu „Obecność a czas na zadaniach” do podtytułu PDF. */
export function formatReconciliationPeriodLabel(period: {
  readonly type: ReconciliationPeriodType;
  readonly key: string;
  readonly from: string;
  readonly to: string;
}): string {
  if (period.type === "MONTH") {
    return formatMonthPeriodLabel(period.key);
  }
  const from = parseLocalDate(period.from);
  const to = parseLocalDate(period.to);
  const fromMonth = POLISH_MONTHS_GENITIVE[from.month - 1] ?? "";
  const toMonth = POLISH_MONTHS_GENITIVE[to.month - 1] ?? "";
  if (from.year === to.year) {
    return `Tydzień ${period.key} (od ${from.day} ${fromMonth} do ${to.day} ${toMonth} ${to.year})`;
  }
  return `Tydzień ${period.key} (od ${from.day} ${fromMonth} ${from.year} do ${to.day} ${toMonth} ${to.year})`;
}
