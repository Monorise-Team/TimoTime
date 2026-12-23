import {
  TIME_ENTRY_KIND_LABELS,
  type ApproveTimesheetsResult,
  type TeamTimesheet,
  type TimeCorrectionAction,
  type TimeCorrectionStatus,
  type TimeEntryKind,
  type TimesheetBlocker,
  type TimesheetState,
} from "@timotime/client";
import { MAX_APPROVED_TIMESHEETS, type ApiErrorDetail } from "@timotime/contracts";
import type { BadgeTone } from "@monorise-team/ui";
import { formatZonedShortDate, formatZonedTime } from "@/lib/zoned-time";

export const MONTH_KEY_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

const POLISH_MONTHS_LOWER: readonly string[] = [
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

const POLISH_WEEKDAYS_LOWER: readonly string[] = [
  "niedziela",
  "poniedziałek",
  "wtorek",
  "środa",
  "czwartek",
  "piątek",
  "sobota",
];

export const TIMESHEET_STATE_LABELS: Record<TimesheetState, string> = {
  IN_PROGRESS: "Trwa",
  OPEN: "Czeka na zatwierdzenie",
  APPROVED: "Zatwierdzony",
  REOPENED: "Otwarty ponownie",
};

export const TIMESHEET_STATE_TONES: Record<TimesheetState, BadgeTone> = {
  IN_PROGRESS: "neutral",
  OPEN: "warning",
  APPROVED: "success",
  REOPENED: "warning",
};

export const CORRECTION_ACTION_LABELS: Record<TimeCorrectionAction, string> = {
  ADD: "Dodanie wpisu",
  CHANGE: "Zmiana wpisu",
  REMOVE: "Usunięcie wpisu",
};

export const CORRECTION_STATUS_LABELS: Record<TimeCorrectionStatus, string> = {
  PENDING: "Czeka",
  ACCEPTED: "Przyjęta",
  REJECTED: "Odrzucona",
  WITHDRAWN: "Wycofana",
};

export const CORRECTION_STATUS_TONES: Record<TimeCorrectionStatus, BadgeTone> = {
  PENDING: "warning",
  ACCEPTED: "success",
  REJECTED: "danger",
  WITHDRAWN: "neutral",
};

export const NO_WORK_SCHEDULE_BANNER =
  "Nie masz ustawionego wymiaru pracy. Ustawi go osoba, która prowadzi kadry w firmie.";

export const APPROVED_MONTH_MESSAGE =
  "Miesiąc jest zatwierdzony. Żeby coś zmienić, poproś osobę, która go zatwierdziła, o ponowne otwarcie.";

export const CANNOT_DECIDE_OWN_MONTH_MESSAGE = "Własny miesiąc zatwierdza inna osoba z uprawnieniem.";

/** Odczytuje parametr `?month=YYYY-MM`. Zwraca `null`, gdy brak albo niepoprawny. */
export function parseMonthParam(search: string): string | null {
  const raw = new URLSearchParams(search).get("month")?.trim() ?? "";
  return MONTH_KEY_REGEX.test(raw) ? raw : null;
}

/**
 * Buduje ścieżkę URL z ustawionym albo usuniętym `?month=`, zachowując `?period=` i inne parametry.
 * Opcjonalny `nextHash` pozwala jednocześnie zmienić fragment `#...`.
 */
export function buildMonthUrl(
  location: { pathname: string; search: string; hash: string },
  monthKey: string | null,
  nextHash?: string,
): string {
  const params = new URLSearchParams(location.search);
  if (monthKey) {
    params.set("month", monthKey);
  } else {
    params.delete("month");
  }
  const query = params.toString();
  const pathname = location.pathname.startsWith("/") && !location.pathname.startsWith("//") ? location.pathname : "/";
  const rawHash = nextHash ?? location.hash;
  const hash = rawHash.startsWith("#") ? rawHash : "";
  return `${pathname}${query ? `?${query}` : ""}${hash}`;
}

/** Bieżący miesiąc `YYYY-MM` w strefie przeglądarki. */
export function currentBrowserMonth(now = new Date()): string {
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/** Poprzedni miesiąc `YYYY-MM` (np. `2026-01` daje `2025-12`). */
export function previousMonthKey(monthKey: string): string {
  if (!MONTH_KEY_REGEX.test(monthKey)) return monthKey;
  const [year = 1970, month = 1] = monthKey.split("-").map(Number);
  if (month === 1) return `${String(year - 1).padStart(4, "0")}-12`;
  return `${String(year).padStart(4, "0")}-${String(month - 1).padStart(2, "0")}`;
}

/** Nagłówek miesiąca po polsku, np. „listopad 2026”. */
export function formatMonthHeading(monthKey: string): string {
  if (!MONTH_KEY_REGEX.test(monthKey)) return monthKey;
  const [year = 1970, month = 1] = monthKey.split("-").map(Number);
  const name = POLISH_MONTHS_LOWER[month - 1] ?? "";
  return `${name} ${year}`;
}

/** Nazwa miesiąca wielką literą, np. „Listopad”. */
export function formatMonthNameCapitalized(monthKey: string): string {
  if (!MONTH_KEY_REGEX.test(monthKey)) return monthKey;
  const month = Number(monthKey.split("-")[1]);
  const name = POLISH_MONTHS_LOWER[month - 1] ?? "";
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : monthKey;
}

/** Etykieta dnia w tabeli bez zależności od strefy przeglądarki, np. „01.11, niedziela”. */
export function formatDayRowLabel(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return dateKey;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const weekdayIndex = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const weekday = POLISH_WEEKDAYS_LOWER[weekdayIndex] ?? "";
  return `${match[3]}.${match[2]}, ${weekday}`;
}

function isPolishFew(count: number): boolean {
  const abs = Math.abs(Math.trunc(count));
  const lastTwo = abs % 100;
  const last = abs % 10;
  return last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14);
}

/** Odmiana liczby czekających poprawek: 1 poprawka czeka, 2 poprawki czekają, 5 poprawek czeka. */
export function formatPendingCorrections(count: number): string {
  const abs = Math.max(0, Math.trunc(count));
  if (abs === 1) return "1 poprawka czeka";
  if (isPolishFew(abs)) return `${abs} poprawki czekają`;
  return `${abs} poprawek czeka`;
}

/** Odmiana liczby dni nieobecności: 0 dni, 1 dzień, 2 dni. */
export function formatAbsentDays(count: number): string {
  const abs = Math.max(0, Math.trunc(count));
  return abs === 1 ? "1 dzień" : `${abs} dni`;
}

/** Komunikat po zatwierdzeniu miesięcy: „Zatwierdzono 1 osobę / 2 osoby / 5 osób”. */
export function formatApprovedPersonsCount(count: number): string {
  const abs = Math.max(0, Math.trunc(count));
  if (abs === 1) return "Zatwierdzono 1 osobę";
  if (isPolishFew(abs)) return `Zatwierdzono ${abs} osoby`;
  return `Zatwierdzono ${abs} osób`;
}

/** Dopełniacz liczby osób do komunikatu potwierdzenia: „1 osoby”, „4 osób”. */
export function formatPersonsGenitive(count: number): string {
  const abs = Math.max(0, Math.trunc(count));
  return abs === 1 ? "1 osoby" : `${abs} osób`;
}

/** Czytelny opis pojedynczej przeszkody zatwierdzenia miesiąca. */
export function formatBlockerLabel(blocker: TimesheetBlocker, pendingCorrections?: number): string {
  switch (blocker) {
    case "MONTH_NOT_ENDED":
      return "Miesiąc jeszcze trwa";
    case "NO_WORK_SCHEDULE":
      return "Brak wymiaru pracy";
    case "OPEN_ENTRY":
      return "Trwający wpis";
    case "PENDING_CORRECTIONS":
      return pendingCorrections && pendingCorrections > 0
        ? formatPendingCorrections(pendingCorrections)
        : "Czekające poprawki";
  }
}

/** Lista opisów przeszkód dla jednego miesiąca. */
export function formatTimesheetBlockers(blockers: readonly TimesheetBlocker[], pendingCorrections?: number): string[] {
  return blockers.map((blocker) => formatBlockerLabel(blocker, pendingCorrections));
}

/**
 * Lista opisów przeszkód osoby w tabeli zespołu (w tym brak prawa do zatwierdzenia). W trybie wsparcia
 * (`canApproveTime` równe `false`) operator nie zatwierdza nikogo, więc tego dopisku nie ma.
 */
export function formatTeamPersonBlockers(
  person: Pick<TeamTimesheet, "state" | "blockers" | "pendingCorrections" | "canDecide">,
  { canApproveTime = true }: { canApproveTime?: boolean } = {},
): string[] {
  if (person.state === "APPROVED") return [];
  const labels = formatTimesheetBlockers(person.blockers, person.pendingCorrections);
  if (canApproveTime && !person.canDecide) {
    labels.push("Zatwierdza inna osoba");
  }
  return labels;
}

type ApprovalOutcome = ApproveTimesheetsResult["results"][number]["outcome"];

/** Opis powodu pominięcia osoby po zatwierdzaniu zbiorczym. */
export function formatApprovalOutcomeReason(outcome: ApprovalOutcome, blockers: readonly TimesheetBlocker[]): string {
  if (outcome === "ALREADY_APPROVED") return "Miesiąc był już zatwierdzony";
  if (outcome === "NOT_ALLOWED") return "Brak uprawnienia do zatwierdzenia";
  if (outcome === "BLOCKED") {
    const labels = formatTimesheetBlockers(blockers);
    return labels.length > 0 ? labels.join(", ") : "Miesiąc ma przeszkody";
  }
  return "Zatwierdzono";
}

/** Czy osobę można ręcznie zaznaczyć do zatwierdzenia miesiąca. */
export function canSelectForApproval(person: Pick<TeamTimesheet, "state" | "blockers" | "canDecide">): boolean {
  return person.state !== "APPROVED" && person.canDecide && person.blockers.length === 0;
}

/**
 * Osoby zaznaczane przez „Zaznacz wszystkie”: bez przeszkód, z `canDecide`, niezatwierdzone
 * i z dodatnim czasem pracy (osoby z zerem można zaznaczyć ręcznie).
 */
export function defaultSelectableIds(persons: readonly TeamTimesheet[]): string[] {
  return persons
    .filter((person) => canSelectForApproval(person) && person.totals.workMinutes > 0)
    .map((p) => p.employee.id);
}

/** Dzieli listę identyfikatorów osób na kolejne partie po najwyżej `maxBatchSize`. */
export function chunkEmployeeIds(ids: readonly string[], maxBatchSize = MAX_APPROVED_TIMESHEETS): string[][] {
  const size = Math.max(1, Math.trunc(maxBatchSize));
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += size) {
    chunks.push(ids.slice(index, index + size));
  }
  return chunks;
}

/** Formatuje proponowany albo poprzedni wpis poprawki w strefie firmy. */
export function formatCorrectionSlot(
  slot: { kind: TimeEntryKind; startedAt: string; endedAt: string; note?: string | null },
  timeZone: string,
): string {
  const startDate = formatZonedShortDate(slot.startedAt, timeZone);
  const endDate = formatZonedShortDate(slot.endedAt, timeZone);
  const startTime = formatZonedTime(slot.startedAt, timeZone);
  const endTime = formatZonedTime(slot.endedAt, timeZone);
  const range =
    startDate === endDate
      ? `${startDate}, ${startTime} do ${endTime}`
      : `${startDate} ${startTime} do ${endDate} ${endTime}`;
  const base = `${TIME_ENTRY_KIND_LABELS[slot.kind]}, ${range}`;
  return slot.note ? `${base} (${slot.note})` : base;
}

/** Dzieli błędy `422` z API na błędy przypisane do pól oraz komunikaty ogólne. */
export function mapApiFieldErrors(details: readonly ApiErrorDetail[]): {
  fields: Record<string, string>;
  general: string[];
} {
  const fields: Record<string, string> = {};
  const general: string[] = [];
  for (const detail of details) {
    if (detail.field) {
      if (!fields[detail.field]) fields[detail.field] = detail.message;
    } else if (detail.message) {
      general.push(detail.message);
    }
  }
  return { fields, general };
}

/** Pełna nazwa osoby w kolejności nazwisko i imię dla tabel zespołu. */
export function formatPersonLastFirst(employee: { id: string; firstName: string; lastName: string }): string {
  const full = `${employee.lastName} ${employee.firstName}`.trim();
  return full || employee.id;
}

/** Pełna nazwa osoby w kolejności imię i nazwisko dla nagłówków. */
export function formatPersonFirstLast(employee: { id: string; firstName: string; lastName: string }): string {
  const full = `${employee.firstName} ${employee.lastName}`.trim();
  return full || employee.id;
}
