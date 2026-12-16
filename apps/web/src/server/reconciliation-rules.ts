/**
 * Czyste reguły raportu „Obecność a czas na zadaniach” (K-10, ADR-0115): okresy (tydzień ISO od poniedziałku
 * albo miesiąc kalendarzowy w strefie firmy), podział czasu pracy na dni lokalne i oznaczenia dni.
 *
 * Moduł nie importuje `server-only`, żeby testy jednostkowe działały bez środowiska Next.js.
 */
import type {
  ReconciliationDay,
  ReconciliationFlag,
  ReconciliationPeriodType,
  ReconciliationTotals,
  TimeEntryKind,
} from "@timotime/contracts";
import {
  addDaysToLocalDate,
  getIsoWeek,
  getIsoWeekday,
  getZonedDateTimeParts,
  localStartOfDayUtc,
  parseLocalDate,
  type LocalDateString,
} from "./reminders-rules";

const MINUTE_MS = 60_000;
const WEEK_KEY = /^(\d{4})-W(\d{2})$/;
const MONTH_KEY = /^(\d{4})-(\d{2})$/;

/** Rodzaje wpisów liczone jako czas pracy w raporcie (bez `BREAK`). */
export const RECONCILIATION_WORK_KINDS: readonly TimeEntryKind[] = ["WORK", "REMOTE", "BUSINESS_TRIP"];

export interface ReconciliationPeriod {
  readonly type: ReconciliationPeriodType;
  readonly key: string;
  /** Pierwszy dzień okresu `YYYY-MM-DD` (włącznie). */
  readonly from: LocalDateString;
  /** Ostatni dzień okresu `YYYY-MM-DD` (włącznie). */
  readonly to: LocalDateString;
  readonly previousKey: string;
  readonly nextKey: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function monthKey(year: number, month: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}`;
}

function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Poniedziałek tygodnia ISO zawierającego dany dzień. */
export function mondayOf(dateKey: LocalDateString): LocalDateString {
  return addDaysToLocalDate(dateKey, 1 - getIsoWeekday(dateKey));
}

function weekPeriod(monday: LocalDateString): ReconciliationPeriod {
  return {
    type: "WEEK",
    key: getIsoWeek(monday).key,
    from: monday,
    to: addDaysToLocalDate(monday, 6),
    previousKey: getIsoWeek(addDaysToLocalDate(monday, -7)).key,
    nextKey: getIsoWeek(addDaysToLocalDate(monday, 7)).key,
  };
}

function monthPeriod(year: number, month: number): ReconciliationPeriod {
  const previous = shiftMonth(year, month, -1);
  const next = shiftMonth(year, month, 1);
  return {
    type: "MONTH",
    key: monthKey(year, month),
    from: `${monthKey(year, month)}-01`,
    to: `${monthKey(year, month)}-${pad2(daysInMonth(year, month))}`,
    previousKey: monthKey(previous.year, previous.month),
    nextKey: monthKey(next.year, next.month),
  };
}

/**
 * Okres z klucza `2026-W51` albo `2026-12`. Zwraca `null` dla nieistniejącego tygodnia (np. `2026-W60`) albo
 * miesiąca (`2026-13`). Bez klucza zwraca bieżący tydzień dnia `today`.
 */
export function parseReconciliationPeriod(
  key: string | undefined,
  today: LocalDateString,
): ReconciliationPeriod | null {
  if (key === undefined) return weekPeriod(mondayOf(today));
  const week = WEEK_KEY.exec(key);
  if (week) {
    const isoYear = Number(week[1]);
    const isoWeek = Number(week[2]);
    if (isoWeek < 1 || isoWeek > 53) return null;
    // 4 stycznia zawsze należy do 1. tygodnia ISO swojego roku.
    const jan4 = `${String(isoYear).padStart(4, "0")}-01-04`;
    const monday = addDaysToLocalDate(mondayOf(jan4), (isoWeek - 1) * 7);
    const period = weekPeriod(monday);
    return period.key === key ? period : null;
  }
  const month = MONTH_KEY.exec(key);
  if (month) {
    const year = Number(month[1]);
    const monthNumber = Number(month[2]);
    if (monthNumber < 1 || monthNumber > 12) return null;
    return monthPeriod(year, monthNumber);
  }
  return null;
}

/** Poprzedni pełny tydzień (dla e-maila w dniu `today`). */
export function previousWeekKey(today: LocalDateString): string {
  return getIsoWeek(addDaysToLocalDate(mondayOf(today), -7)).key;
}

/** Poprzedni miesiąc kalendarzowy (dla e-maila w dniu `today`). */
export function previousMonthKey(today: LocalDateString): string {
  const { year, month } = parseLocalDate(today);
  const previous = shiftMonth(year, month, -1);
  return monthKey(previous.year, previous.month);
}

/** Wszystkie dni okresu `[from, to]` rosnąco. */
export function listPeriodDates(period: Pick<ReconciliationPeriod, "from" | "to">): LocalDateString[] {
  const dates: LocalDateString[] = [];
  for (let date = period.from; date <= period.to; date = addDaysToLocalDate(date, 1)) {
    dates.push(date);
  }
  return dates;
}

export interface WorkEntryInput {
  readonly employeeId: string;
  readonly kind: TimeEntryKind;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
}

/**
 * Czas pracy osób w minutach na dzień lokalny firmy w okresie. Wpis przez północ dzieli się między dni,
 * otwarty wpis liczy się do chwili `now`, przerwy (`BREAK`) się nie liczą. Minuty dnia to suma milisekund
 * zaokrąglona w dół, jak w przypomnieniach.
 */
export function computeDailyWorkMinutes(
  entries: readonly WorkEntryInput[],
  period: Pick<ReconciliationPeriod, "from" | "to">,
  timeZone: string,
  now: Date,
): Map<string, Map<LocalDateString, number>> {
  const periodStartMs = localStartOfDayUtc(period.from, timeZone).getTime();
  const periodEndMs = localStartOfDayUtc(addDaysToLocalDate(period.to, 1), timeZone).getTime();
  const msByEmployee = new Map<string, Map<LocalDateString, number>>();

  for (const entry of entries) {
    if (!RECONCILIATION_WORK_KINDS.includes(entry.kind)) continue;
    const startMs = Math.max(entry.startedAt.getTime(), periodStartMs);
    const endMs = Math.min((entry.endedAt ?? now).getTime(), periodEndMs, now.getTime());
    if (endMs <= startMs) continue;

    const days = msByEmployee.get(entry.employeeId) ?? new Map<LocalDateString, number>();
    msByEmployee.set(entry.employeeId, days);
    let cursor = startMs;
    while (cursor < endMs) {
      const dateKey = getZonedDateTimeParts(new Date(cursor), timeZone).dateKey;
      const dayEndMs = localStartOfDayUtc(addDaysToLocalDate(dateKey, 1), timeZone).getTime();
      const segmentEnd = Math.min(endMs, dayEndMs);
      days.set(dateKey, (days.get(dateKey) ?? 0) + (segmentEnd - cursor));
      cursor = segmentEnd;
    }
  }

  const minutesByEmployee = new Map<string, Map<LocalDateString, number>>();
  for (const [employeeId, days] of msByEmployee) {
    const minutes = new Map<LocalDateString, number>();
    for (const [dateKey, ms] of days) {
      const value = Math.floor(ms / MINUTE_MS);
      if (value > 0) minutes.set(dateKey, value);
    }
    if (minutes.size > 0) minutesByEmployee.set(employeeId, minutes);
  }
  return minutesByEmployee;
}

/** Oznaczenia dnia: praca bez czasu na zadaniach, zadania ponad czas pracy, nieobecność z HiraHR. */
export function flagsForDay(workMinutes: number, taskMinutes: number, absent: boolean): ReconciliationFlag[] {
  const flags: ReconciliationFlag[] = [];
  if (workMinutes > 0 && taskMinutes === 0) flags.push("WORK_WITHOUT_TASKS");
  if (taskMinutes > workMinutes) flags.push("TASKS_OVER_WORK");
  if (absent) flags.push("ABSENCE");
  return flags;
}

export function totalsOf(
  items: readonly Pick<ReconciliationTotals, "workMinutes" | "taskMinutes">[],
): ReconciliationTotals {
  const workMinutes = items.reduce((sum, item) => sum + item.workMinutes, 0);
  const taskMinutes = items.reduce((sum, item) => sum + item.taskMinutes, 0);
  return { workMinutes, taskMinutes, differenceMinutes: workMinutes - taskMinutes };
}

export interface PersonDaysInput {
  readonly work: ReadonlyMap<LocalDateString, number> | undefined;
  readonly tasks: ReadonlyMap<LocalDateString, number> | undefined;
  readonly absentDates: ReadonlySet<LocalDateString> | undefined;
}

/** Dni osoby z czasem pracy, czasem na zadaniach albo nieobecnością, rosnąco, z oznaczeniami. */
export function buildPersonDays(dates: readonly LocalDateString[], input: PersonDaysInput): ReconciliationDay[] {
  const days: ReconciliationDay[] = [];
  for (const date of dates) {
    const workMinutes = input.work?.get(date) ?? 0;
    const taskMinutes = input.tasks?.get(date) ?? 0;
    const absent = input.absentDates?.has(date) ?? false;
    if (workMinutes === 0 && taskMinutes === 0 && !absent) continue;
    days.push({
      date,
      workMinutes,
      taskMinutes,
      differenceMinutes: workMinutes - taskMinutes,
      flags: flagsForDay(workMinutes, taskMinutes, absent),
    });
  }
  return days;
}

// ── E-mail z linkiem do raportu (o 9:00 w strefie firmy, za poprzedni okres) ─────────

export const REPORT_EMAIL_HOUR = 9;

const POLISH_MONTHS_NOMINATIVE: readonly string[] = [
  "styczeń",
  "luty",
  "marzec",
  "kwiecień",
  "maj",
  "czerwiec",
  "lipiec",
  "sierpień",
  "wrzesień",
  "październik",
  "listopad",
  "grudzień",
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

export interface ReportEmailSchedule {
  readonly frequency: "WEEKLY" | "MONTHLY";
  readonly weekday: number | null;
  readonly monthDay: number | null;
}

/**
 * Okres, za który należy dziś wysłać e-mail (`2026-W51` albo `2026-11`), albo `null`, gdy to nie ten dzień
 * albo jest przed 9:00 w strefie firmy.
 */
export function dueReportEmailPeriod(
  schedule: ReportEmailSchedule,
  local: { readonly dateKey: LocalDateString; readonly hour: number },
): string | null {
  if (local.hour < REPORT_EMAIL_HOUR) return null;
  if (schedule.frequency === "WEEKLY") {
    return schedule.weekday === getIsoWeekday(local.dateKey) ? previousWeekKey(local.dateKey) : null;
  }
  return schedule.monthDay === parseLocalDate(local.dateKey).day ? previousMonthKey(local.dateKey) : null;
}

function formatDayMonth(dateKey: LocalDateString): string {
  const { day, month } = parseLocalDate(dateKey);
  return `${day} ${POLISH_MONTHS_GENITIVE[month - 1]!}`;
}

/** Tytuł i treść e-maila: tylko okres i zachęta do otwarcia raportu, bez liczb i nazwisk (ADR-0115). */
export function buildReportEmailMessage(period: ReconciliationPeriod): {
  readonly title: string;
  readonly body: string;
} {
  const title = "Raport obecności i czasu na zadaniach";
  if (period.type === "WEEK") {
    const year = parseLocalDate(period.to).year;
    return {
      title,
      body: `Raport za tydzień od ${formatDayMonth(period.from)} do ${formatDayMonth(period.to)} ${year} r. czeka w TimoTime.`,
    };
  }
  const { year, month } = parseLocalDate(period.from);
  return { title, body: `Raport za ${POLISH_MONTHS_NOMINATIVE[month - 1]!} ${year} r. czeka w TimoTime.` };
}

/** Link do raportu za dany okres w aplikacji (widok „Raporty”). `null`, gdy adres aplikacji jest niepoprawny. */
export function buildReportActionUrl(appUrl: string, periodKey: string): string | null {
  try {
    const parsed = new URL(appUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.origin}/?period=${encodeURIComponent(periodKey)}#raporty`;
  } catch {
    return null;
  }
}
