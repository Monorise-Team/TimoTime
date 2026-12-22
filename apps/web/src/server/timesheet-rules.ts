/**
 * Czyste reguły miesiąca czasu pracy (K-11, ADR-0122): podział wpisów na dni w strefie firmy, norma, nadgodziny,
 * godziny nocne i praca w dni wolne. Okres rozliczeniowy to jeden miesiąc.
 *
 * Moduł nie importuje `server-only`, żeby testy jednostkowe działały bez środowiska Next.js.
 */
import type { TimeEntryKind, TimesheetDay, TimesheetTotals } from "@timotime/contracts";
import { timotimeTimesheetTotals } from "@monorise-team/events";
import {
  listPeriodDates,
  parseReconciliationPeriod,
  RECONCILIATION_WORK_KINDS,
  type ReconciliationPeriod,
} from "./reconciliation-rules";
import {
  addDaysToLocalDate,
  getScheduledMinutesForDate,
  getZonedDateTimeParts,
  localStartOfDayUtc,
  parseLocalDate,
  type LocalDateString,
  type WorkSchedule,
} from "./reminders-rules";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Godziny nocne: od 21:00 do 7:00 w strefie firmy (ADR-0122). */
export const NIGHT_START_HOUR = 21;
export const NIGHT_END_HOUR = 7;

/** Granice dnia i pory nocnej w strefie firmy (milisekundy UTC). */
interface TimesheetDayBounds {
  readonly date: LocalDateString;
  readonly startMs: number;
  /** Koniec nocy z poprzedniego dnia (7:00). */
  readonly morningMs: number;
  /** Początek nocy (21:00). */
  readonly eveningMs: number;
  readonly endMs: number;
}

export interface TimesheetPeriod extends ReconciliationPeriod {
  /** Początek miesiąca w strefie firmy. */
  readonly start: Date;
  /** Początek następnego miesiąca w strefie firmy (wyłącznie). */
  readonly end: Date;
  readonly timeZone: string;
  /** Dni miesiąca policzone raz, bo lista zespołu używa ich dla każdej osoby. */
  readonly days: readonly TimesheetDayBounds[];
}

/** Miesiąc `YYYY-MM` z granicami w strefie firmy albo `null`, gdy klucz jest niepoprawny. */
export function timesheetPeriod(month: string, timeZone: string): TimesheetPeriod | null {
  const period = parseReconciliationPeriod(month, "2000-01-01");
  if (period?.type !== "MONTH") return null;
  const days = listPeriodDates(period).map((date) => ({
    date,
    startMs: localStartOfDayUtc(date, timeZone).getTime(),
    morningMs: localHourUtc(date, NIGHT_END_HOUR, timeZone).getTime(),
    eveningMs: localHourUtc(date, NIGHT_START_HOUR, timeZone).getTime(),
    endMs: localStartOfDayUtc(addDaysToLocalDate(date, 1), timeZone).getTime(),
  }));
  return { ...period, timeZone, days, start: new Date(days[0]!.startMs), end: new Date(days.at(-1)!.endMs) };
}

/** Miesiąc kalendarzowy dnia `dateKey` (`YYYY-MM`). */
export function monthOfDate(dateKey: LocalDateString): string {
  return dateKey.slice(0, 7);
}

/** Miesiąc przesunięty o `delta` miesięcy. */
export function shiftMonthKey(month: string, delta: number): string {
  const { year, month: number } = parseLocalDate(`${month}-01`);
  const index = year * 12 + (number - 1) + delta;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/**
 * Chwila UTC pełnej godziny lokalnej w danym dniu. Zmiana czasu wypada między 1:00 a 4:00, więc 7:00 i 21:00
 * istnieją zawsze dokładnie raz; różnicę od północy (np. doba 23-godzinna) poprawia porównanie z zegarem strefy.
 */
export function localHourUtc(dateKey: LocalDateString, hour: number, timeZone: string): Date {
  const guess = new Date(localStartOfDayUtc(dateKey, timeZone).getTime() + hour * HOUR_MS);
  const parts = getZonedDateTimeParts(guess, timeZone);
  const localMinutes = (parts.dateKey === dateKey ? 0 : 24 * 60) + parts.hour * 60 + parts.minute;
  return new Date(guess.getTime() - (localMinutes - hour * 60) * MINUTE_MS);
}

export interface TimesheetEntry {
  readonly kind: TimeEntryKind;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
}

export interface TimesheetInput {
  readonly period: TimesheetPeriod;
  readonly entries: readonly TimesheetEntry[];
  /** Wymiar pracy z Core; bez niego nie ma normy ani nadgodzin. */
  readonly schedule: WorkSchedule | null;
  /** Dni wolne z kalendarza firmy (ADR-0107). */
  readonly companyDaysOff: ReadonlySet<LocalDateString>;
  /** Dni zatwierdzonych nieobecności z HiraHR. */
  readonly absentDates: ReadonlySet<LocalDateString>;
  readonly now: Date;
}

function overlapMs(startMs: number, endMs: number, fromMs: number, toMs: number): number {
  return Math.max(0, Math.min(endMs, toMs) - Math.max(startMs, fromMs));
}

/**
 * Wszystkie dni miesiąca. Wpis przez północ dzieli się między dni, otwarty liczy się do `now`, przerwy się nie liczą.
 *
 * - Dzień wolny (0 minut w wymiarze albo kalendarz firmy) ma normę 0, a cała praca jest pracą w dzień wolny.
 * - Nadgodziny to praca ponad normę w dniu roboczym.
 * - Nieobecność nie zmienia normy: dzień ma tylko oznaczenie.
 */
export function buildTimesheetDays(input: TimesheetInput): TimesheetDay[] {
  const work = input.entries
    .filter((entry) => RECONCILIATION_WORK_KINDS.includes(entry.kind))
    .map((entry) => ({
      startMs: entry.startedAt.getTime(),
      endMs: Math.min((entry.endedAt ?? input.now).getTime(), input.now.getTime()),
    }))
    .filter((entry) => entry.endMs > entry.startMs);

  return input.period.days.map((day) => {
    const { date } = day;
    let workMs = 0;
    let nightMs = 0;
    for (const { startMs, endMs } of work) {
      workMs += overlapMs(startMs, endMs, day.startMs, day.endMs);
      nightMs += overlapMs(startMs, endMs, day.startMs, day.morningMs);
      nightMs += overlapMs(startMs, endMs, day.eveningMs, day.endMs);
    }

    const scheduled = getScheduledMinutesForDate(input.schedule, date);
    const dayOff = input.companyDaysOff.has(date) || (input.schedule !== null && scheduled === 0);
    const normMinutes = dayOff ? 0 : scheduled;
    const workMinutes = Math.floor(workMs / MINUTE_MS);
    return {
      date,
      workMinutes,
      normMinutes,
      overtimeMinutes: dayOff || input.schedule === null ? 0 : Math.max(0, workMinutes - normMinutes),
      nightMinutes: Math.floor(nightMs / MINUTE_MS),
      dayOff,
      absent: input.absentDates.has(date),
    };
  });
}

/** Sumy miesiąca, liczone tak samo jak u odbiorcy zdarzenia. */
export function timesheetTotals(days: readonly TimesheetDay[]): TimesheetTotals {
  return timotimeTimesheetTotals(days);
}

export interface TimeRange {
  readonly startedAt: Date;
  /** `null` oznacza wpis, który jeszcze trwa. */
  readonly endedAt: Date | null;
}

/** Czy dwa wpisy mają wspólny czas; stykające się końcami (praca do 12:00, przerwa od 12:00) nie mają. */
export function rangesOverlap(a: TimeRange, b: TimeRange): boolean {
  const aEnd = a.endedAt?.getTime() ?? Infinity;
  const bEnd = b.endedAt?.getTime() ?? Infinity;
  return a.startedAt.getTime() < bEnd && b.startedAt.getTime() < aEnd;
}
