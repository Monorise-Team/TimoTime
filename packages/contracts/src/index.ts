/**
 * Kontrakt API TimoTime (`https://time.monorise.studio/api/v1`): schematy i typy wspólne dla serwera,
 * przeglądarki i telefonu. Format odpowiedzi jak w standardzie API Monorise: `{ data, meta, error }`.
 */
import { z } from "zod";

export const API_PREFIX = "/api/v1";

// ── Odpowiedzi i błędy ──────────────────────────────────────────────────────

export const ERROR_CODES = [
  "UNAUTHENTICATED",
  "PERMISSION_DENIED",
  "PRODUCT_ACCESS_REQUIRED",
  "NOT_FOUND",
  "VALIDATION_FAILED",
  "CONFLICT",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
] as const;
export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ApiErrorDetail = z.object({
  field: z.string().optional(),
  message: z.string(),
});
export type ApiErrorDetail = z.infer<typeof ApiErrorDetail>;

export const ApiErrorBody = z.object({
  code: ErrorCode,
  message: z.string(),
  details: z.array(ApiErrorDetail),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;

export const ApiMeta = z.object({
  requestId: z.string(),
});
export type ApiMeta = z.infer<typeof ApiMeta>;

/** Koperta udanej odpowiedzi API TimoTime: `{ data, meta, error: null }` (ADR-0044). */
export function apiSuccessSchema<T extends z.ZodType>(data: T) {
  return z.object({
    data,
    meta: ApiMeta,
    error: z.null(),
  });
}

/** Koperta odpowiedzi błędu API TimoTime: `{ data: null, meta, error }` (ADR-0044). */
export function apiErrorSchema<T extends z.ZodType = typeof ApiErrorBody>(error?: T) {
  return z.object({
    data: z.null(),
    meta: ApiMeta,
    error: (error ?? ApiErrorBody) as T,
  });
}

export const ApiErrorResponse = apiErrorSchema();
export type ApiErrorResponse = z.infer<typeof ApiErrorResponse>;

export interface ApiResponse<T> {
  data: T | null;
  meta: { requestId?: string; [key: string]: unknown };
  error: ApiErrorBody | null;
}

export const Health = z.object({
  status: z.literal("ok"),
  version: z.string().nullable(),
});
export type Health = z.infer<typeof Health>;

// ── Zalogowana osoba i firma (z MonoriseCore) ───────────────────────────────

export const Capabilities = z.object({
  trackOwnTime: z.boolean(),
  viewTeam: z.boolean(),
  /** Firma ma dzienne sumy czasu na zadaniach z KivoTasks (K-10, ADR-0115): pokazujemy porównanie. */
  hasTaskTime: z.boolean(),
  /** Osoba ma `timotime.reports.reconciliation` (raport obecności i czasu na zadaniach, ustawienie e-maila). */
  viewReconciliation: z.boolean(),
  /** Osoba ma też `timotime.reports.export` (pliki XLSX, PDF i CSV raportu). */
  exportReconciliation: z.boolean(),
  /** Osoba ma `timotime.entries.approve`: rozpatruje poprawki i zatwierdza miesiące (K-11, ADR-0122). */
  approveTime: z.boolean(),
  /** Osoba ogląda miesiące zespołu: zatwierdza je (`approveTime`) albo to operator w trybie wsparcia (ADR-0119). */
  viewTeamMonths: z.boolean(),
  /** Osoba ma też `timotime.reports.export` (pliki XLSX, PDF i CSV z miesiącem zespołu). */
  exportTimesheets: z.boolean(),
});
export type Capabilities = z.infer<typeof Capabilities>;

export const Me = z.object({
  account: z.object({
    id: z.string(),
    /** `null` w trybie wsparcia: operator nie ma konta w firmie. */
    email: z.string().nullable(),
  }),
  employee: z.object({
    id: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    fullName: z.string(),
    jobTitle: z.string().nullable(),
  }),
  organization: z.object({
    id: z.string(),
    name: z.string(),
  }),
  /** Aplikacje osoby w firmie z `GET /core/v1/me` (ADR-0118). */
  apps: z.object({
    products: z.array(z.string()),
    portal: z.boolean(),
  }),
  /** Tryb wsparcia (ADR-0119): operator Monorise ogląda dane firmy do końca zgody Ownera. Dla osób z firmy `null`. */
  support: z.object({ expiresAt: z.iso.datetime() }).nullable(),
  capabilities: Capabilities,
});
export type Me = z.infer<typeof Me>;

// ── Rejestracja czasu pracy ─────────────────────────────────────────────────

export const TIME_ENTRY_KINDS = ["WORK", "BREAK", "REMOTE", "BUSINESS_TRIP"] as const;
export const TimeEntryKind = z.enum(TIME_ENTRY_KINDS);
export type TimeEntryKind = z.infer<typeof TimeEntryKind>;

export const TIME_ENTRY_KIND_LABELS: Record<TimeEntryKind, string> = {
  WORK: "Praca",
  BREAK: "Przerwa",
  REMOTE: "Praca zdalna",
  BUSINESS_TRIP: "Wyjście służbowe",
};

export const TimeEntry = z.object({
  id: z.string(),
  organizationId: z.string(),
  accountId: z.string(),
  employeeId: z.string(),
  kind: TimeEntryKind,
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TimeEntry = z.infer<typeof TimeEntry>;

export const StartTimeEntryInput = z.object({
  kind: TimeEntryKind,
  note: z
    .string()
    .trim()
    .max(500, "Notatka może mieć najwyżej 500 znaków")
    .transform((value) => (value.length > 0 ? value : undefined))
    .optional(),
});
export type StartTimeEntryInput = z.input<typeof StartTimeEntryInput>;

export const StopTimeEntryInput = z.object({
  note: z
    .string()
    .trim()
    .max(500, "Notatka może mieć najwyżej 500 znaków")
    .transform((value) => (value.length > 0 ? value : undefined))
    .optional(),
});
export type StopTimeEntryInput = z.input<typeof StopTimeEntryInput>;

export const MAX_ENTRIES_RANGE_DAYS = 31;
const MAX_ENTRIES_RANGE_MS = MAX_ENTRIES_RANGE_DAYS * 24 * 60 * 60 * 1000;
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function parseDateParam(value: string, bound: "start" | "end"): Date | null {
  if (DATE_ONLY_REGEX.test(value)) {
    const suffix = bound === "start" ? "T00:00:00.000Z" : "T23:59:59.999Z";
    const parsed = new Date(`${value}${suffix}`);
    if (Number.isNaN(parsed.getTime())) return null;
    // Odrzuć nierealne daty, np. 2026-02-31, które Date przesuwa na marzec.
    if (parsed.toISOString().slice(0, 10) !== value) return null;
    return parsed;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export const TimeEntriesQuery = z
  .object({
    from: z.string().trim().min(1).optional(),
    to: z.string().trim().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const fromDate = value.from ? parseDateParam(value.from, "start") : parseDateParam(today, "start");
    const toDate = value.to ? parseDateParam(value.to, "end") : parseDateParam(today, "end");

    if (value.from && !fromDate) {
      ctx.addIssue({ code: "custom", path: ["from"], message: "Podaj poprawną datę początkową (ISO 8601)" });
    }
    if (value.to && !toDate) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "Podaj poprawną datę końcową (ISO 8601)" });
    }
    if (!fromDate || !toDate) return;

    if (fromDate.getTime() > toDate.getTime()) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "Data końcowa nie może być wcześniejsza niż początkowa" });
      return;
    }
    if (toDate.getTime() - fromDate.getTime() > MAX_ENTRIES_RANGE_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: `Zakres nie może przekraczać ${MAX_ENTRIES_RANGE_DAYS} dni`,
      });
    }
  });
export type TimeEntriesQuery = z.infer<typeof TimeEntriesQuery>;

/** Wylicza granice przedziału `[from, to]` po walidacji `TimeEntriesQuery` (domyślnie dzisiejszy dzień w UTC). */
export function resolveEntriesRange(query: TimeEntriesQuery, now = new Date()): { from: Date; to: Date } {
  const parsed = TimeEntriesQuery.parse(query);
  const today = now.toISOString().slice(0, 10);
  const from = parsed.from ? parseDateParam(parsed.from, "start")! : parseDateParam(today, "start")!;
  const to = parsed.to ? parseDateParam(parsed.to, "end")! : parseDateParam(today, "end")!;
  return { from, to };
}

export const TimeEntriesList = z.object({
  entries: z.array(TimeEntry),
  from: z.string(),
  to: z.string(),
});
export type TimeEntriesList = z.infer<typeof TimeEntriesList>;

// ── Widok zespołu (kierownik) ───────────────────────────────────────────────

export const TeamEmployee = z.object({
  id: z.string(),
  firstName: z.string(),
  lastName: z.string(),
});
export type TeamEmployee = z.infer<typeof TeamEmployee>;

export const TeamTimeEntry = TimeEntry.extend({
  employee: TeamEmployee,
});
export type TeamTimeEntry = z.infer<typeof TeamTimeEntry>;

/** Zatwierdzona nieobecność pracownika z HiraHR bez rodzaju nieobecności (K-05, ADR-0105). */
export const TeamAbsence = z.object({
  id: z.string(),
  employeeId: z.string(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  employee: TeamEmployee,
});
export type TeamAbsence = z.infer<typeof TeamAbsence>;

export const TeamCurrentList = z.object({
  entries: z.array(TeamTimeEntry),
  absences: z.array(TeamAbsence),
});
export type TeamCurrentList = z.infer<typeof TeamCurrentList>;

export const TeamTimeEntriesList = z.object({
  entries: z.array(TeamTimeEntry),
  absences: z.array(TeamAbsence),
  from: z.string(),
  to: z.string(),
});
export type TeamTimeEntriesList = z.infer<typeof TeamTimeEntriesList>;

// ── Czas na zadaniach z KivoTasks i raport obecności (K-10, ADR-0115) ───────

const DateOnly = z.iso.date();
const Minutes = z.number().int().min(0);

/** Dzienna suma czasu na zadaniach w KivoTasks (dzień w strefie firmy). */
export const TaskTimeDay = z.object({
  date: DateOnly,
  minutes: Minutes.max(1440),
});
export type TaskTimeDay = z.infer<typeof TaskTimeDay>;

/** Zapytanie o własny czas na zadaniach: dni `YYYY-MM-DD` włącznie, najwyżej 31 dni. */
export const TaskTimeQuery = z
  .object({
    from: DateOnly,
    to: DateOnly,
  })
  .superRefine((value, ctx) => {
    if (value.from > value.to) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "Data końcowa nie może być wcześniejsza niż początkowa" });
      return;
    }
    const days = (Date.parse(`${value.to}T00:00:00Z`) - Date.parse(`${value.from}T00:00:00Z`)) / 86_400_000 + 1;
    if (days > MAX_ENTRIES_RANGE_DAYS) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: `Zakres nie może przekraczać ${MAX_ENTRIES_RANGE_DAYS} dni`,
      });
    }
  });
export type TaskTimeQuery = z.infer<typeof TaskTimeQuery>;

export const TaskTimeList = z.object({
  from: DateOnly,
  to: DateOnly,
  /** Tylko dni z zapisaną sumą (także 0 po usunięciu wpisów w KivoTasks). */
  days: z.array(TaskTimeDay),
});
export type TaskTimeList = z.infer<typeof TaskTimeList>;

/** Okres raportu: tydzień ISO od poniedziałku (`2026-W51`) albo miesiąc kalendarzowy (`2026-12`). */
export const RECONCILIATION_PERIOD_REGEX = /^\d{4}-(W\d{2}|\d{2})$/;
export const RECONCILIATION_PERIOD_TYPES = ["WEEK", "MONTH"] as const;
export const ReconciliationPeriodType = z.enum(RECONCILIATION_PERIOD_TYPES);
export type ReconciliationPeriodType = z.infer<typeof ReconciliationPeriodType>;

export const ReconciliationQuery = z.object({
  /** Domyślnie bieżący tydzień w strefie firmy. */
  period: z
    .string()
    .trim()
    .regex(RECONCILIATION_PERIOD_REGEX, "Podaj tydzień (np. 2026-W51) albo miesiąc (np. 2026-12)")
    .optional(),
});
export type ReconciliationQuery = z.infer<typeof ReconciliationQuery>;

/**
 * Oznaczenia dnia w raporcie: praca bez czasu na zadaniach, czas na zadaniach ponad czas pracy
 * i nieobecność z HiraHR (bez rodzaju). Raport niczego nie ocenia, tylko pokazuje.
 */
export const RECONCILIATION_FLAGS = ["WORK_WITHOUT_TASKS", "TASKS_OVER_WORK", "ABSENCE"] as const;
export const ReconciliationFlag = z.enum(RECONCILIATION_FLAGS);
export type ReconciliationFlag = z.infer<typeof ReconciliationFlag>;

export const ReconciliationTotals = z.object({
  /** Czas pracy z TimoTime (`WORK`, `REMOTE`, `BUSINESS_TRIP`, bez `BREAK`). */
  workMinutes: Minutes,
  /** Czas na zadaniach z KivoTasks. */
  taskMinutes: Minutes,
  /** Czas pracy minus czas na zadaniach (ujemna, gdy na zadaniach zapisano więcej). */
  differenceMinutes: z.number().int(),
});
export type ReconciliationTotals = z.infer<typeof ReconciliationTotals>;

export const ReconciliationDay = ReconciliationTotals.extend({
  date: DateOnly,
  flags: z.array(ReconciliationFlag),
});
export type ReconciliationDay = z.infer<typeof ReconciliationDay>;

export const ReconciliationPerson = ReconciliationTotals.extend({
  employee: TeamEmployee,
  /** Dni okresu z czasem pracy, czasem na zadaniach albo nieobecnością (rosnąco). */
  days: z.array(ReconciliationDay),
});
export type ReconciliationPerson = z.infer<typeof ReconciliationPerson>;

export const ReconciliationReport = z.object({
  period: z.object({
    type: ReconciliationPeriodType,
    key: z.string(),
    from: DateOnly,
    to: DateOnly,
    previousKey: z.string(),
    nextKey: z.string(),
  }),
  timeZone: z.string(),
  persons: z.array(ReconciliationPerson),
  totals: ReconciliationTotals,
});
export type ReconciliationReport = z.infer<typeof ReconciliationReport>;

export const REPORT_EMAIL_FREQUENCIES = ["WEEKLY", "MONTHLY"] as const;
export const ReportEmailFrequency = z.enum(REPORT_EMAIL_FREQUENCIES);
export type ReportEmailFrequency = z.infer<typeof ReportEmailFrequency>;

/** Ustawienie e-maila z linkiem do raportu (o 9:00 w strefie firmy, za poprzedni tydzień albo miesiąc). */
export const ReportEmailSettings = z.object({
  frequency: ReportEmailFrequency,
  /** Dzień tygodnia ISO 1–7 (poniedziałek = 1) przy `WEEKLY`. */
  weekday: z.number().int().min(1).max(7).nullable(),
  /** Dzień miesiąca 1–28 przy `MONTHLY`. */
  monthDay: z.number().int().min(1).max(28).nullable(),
  /** Okres ostatniego wysłanego e-maila, np. `2026-W51` albo `2026-12`. */
  lastSentPeriod: z.string().nullable(),
});
export type ReportEmailSettings = z.infer<typeof ReportEmailSettings>;

export const UpdateReportEmailInput = z.discriminatedUnion("frequency", [
  z.strictObject({
    frequency: z.literal("WEEKLY"),
    weekday: z.number().int().min(1, "Wybierz dzień tygodnia 1–7").max(7, "Wybierz dzień tygodnia 1–7"),
  }),
  z.strictObject({
    frequency: z.literal("MONTHLY"),
    monthDay: z.number().int().min(1, "Wybierz dzień miesiąca 1–28").max(28, "Wybierz dzień miesiąca 1–28"),
  }),
]);
export type UpdateReportEmailInput = z.infer<typeof UpdateReportEmailInput>;

// ── Miesiąc czasu pracy: podsumowanie, poprawki i zatwierdzanie (K-11, ADR-0122) ─────────

export const TimesheetMonthKey = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Podaj miesiąc (np. 2026-11)");
export type TimesheetMonthKey = z.infer<typeof TimesheetMonthKey>;

/** Identyfikator osoby albo poprawki w ścieżce. */
export const TimesheetPathId = z.uuid("Niepoprawny identyfikator");

/** Dzień miesiąca w strefie firmy, w tym samym kształcie co w zdarzeniu `timotime.timesheet.approved`. */
export const TimesheetDay = z.object({
  date: DateOnly,
  /** Czas pracy (`WORK`, `REMOTE`, `BUSINESS_TRIP`) bez przerw. */
  workMinutes: Minutes,
  /** Norma dnia z wymiaru pracy i kalendarza firmy; 0 w dzień wolny. */
  normMinutes: Minutes,
  /** Praca ponad normę w dniu roboczym. */
  overtimeMinutes: Minutes,
  /** Praca od 21:00 do 7:00 w strefie firmy. */
  nightMinutes: Minutes,
  /** Dzień bez pracy w wymiarze osoby albo dzień wolny z kalendarza firmy. */
  dayOff: z.boolean(),
  /** Zatwierdzona nieobecność z HiraHR (bez rodzaju). */
  absent: z.boolean(),
});
export type TimesheetDay = z.infer<typeof TimesheetDay>;

export const TimesheetTotals = z.object({
  workMinutes: Minutes,
  normMinutes: Minutes,
  overtimeMinutes: Minutes,
  nightMinutes: Minutes,
  /** Praca w dni wolne (niedziela, święto, wolna sobota). */
  dayOffWorkMinutes: Minutes,
  /** Dni nieobecności, które byłyby dniami pracy. */
  absentDays: z.number().int().min(0).max(31),
});
export type TimesheetTotals = z.infer<typeof TimesheetTotals>;

/** Stan miesiąca: trwa, czeka na zatwierdzenie, zatwierdzony albo ponownie otwarty. */
export const TIMESHEET_STATES = ["IN_PROGRESS", "OPEN", "APPROVED", "REOPENED"] as const;
export const TimesheetState = z.enum(TIMESHEET_STATES);
export type TimesheetState = z.infer<typeof TimesheetState>;

/** Co blokuje zatwierdzenie miesiąca. */
export const TIMESHEET_BLOCKERS = ["MONTH_NOT_ENDED", "NO_WORK_SCHEDULE", "OPEN_ENTRY", "PENDING_CORRECTIONS"] as const;
export const TimesheetBlocker = z.enum(TIMESHEET_BLOCKERS);
export type TimesheetBlocker = z.infer<typeof TimesheetBlocker>;

export const TIME_CORRECTION_ACTIONS = ["ADD", "CHANGE", "REMOVE"] as const;
export const TimeCorrectionAction = z.enum(TIME_CORRECTION_ACTIONS);
export type TimeCorrectionAction = z.infer<typeof TimeCorrectionAction>;

export const TIME_CORRECTION_STATUSES = ["PENDING", "ACCEPTED", "REJECTED", "WITHDRAWN"] as const;
export const TimeCorrectionStatus = z.enum(TIME_CORRECTION_STATUSES);
export type TimeCorrectionStatus = z.infer<typeof TimeCorrectionStatus>;

/** Poprawka wpisu: dodanie, zmiana albo usunięcie, z powodem. */
export const TimeCorrection = z.object({
  id: z.string(),
  employeeId: z.string(),
  action: TimeCorrectionAction,
  /** Poprawiany wpis; przy `ADD` identyfikator, który wpis dostanie po przyjęciu. */
  entryId: z.string(),
  /** Wpis z chwili zgłoszenia (`CHANGE` i `REMOVE`). */
  original: z.object({ kind: TimeEntryKind, startedAt: z.string(), endedAt: z.string() }).nullable(),
  /** Proponowany wpis (`ADD` i `CHANGE`). */
  proposed: z
    .object({ kind: TimeEntryKind, startedAt: z.string(), endedAt: z.string(), note: z.string().nullable() })
    .nullable(),
  reason: z.string(),
  status: TimeCorrectionStatus,
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  createdAt: z.string(),
});
export type TimeCorrection = z.infer<typeof TimeCorrection>;

const TimesheetPeriod = z.object({
  month: z.string(),
  from: DateOnly,
  to: DateOnly,
  previousMonth: z.string(),
  /** `null`, gdy następny miesiąc jeszcze się nie zaczął. */
  nextMonth: z.string().nullable(),
  timeZone: z.string(),
});

const TimesheetSummary = z.object({
  state: TimesheetState,
  /** Numer ostatniego zatwierdzenia albo `null`, gdy miesiąca nikt jeszcze nie zatwierdził. */
  revision: z.number().int().min(1).nullable(),
  approvedAt: z.string().nullable(),
  reopenedAt: z.string().nullable(),
  reopenReason: z.string().nullable(),
  /** Bez wymiaru pracy nie da się policzyć normy ani nadgodzin. */
  hasWorkSchedule: z.boolean(),
  totals: TimesheetTotals,
  blockers: z.array(TimesheetBlocker),
});

/** Miesiąc jednej osoby: dni, wpisy i poprawki. */
export const Timesheet = TimesheetPeriod.extend(TimesheetSummary.shape).extend({
  employee: TeamEmployee,
  days: z.array(TimesheetDay),
  /** Wpisy nakładające się na miesiąc, rosnąco. */
  entries: z.array(TimeEntry),
  /** Poprawki dotyczące tego miesiąca, od najnowszej. */
  corrections: z.array(TimeCorrection),
  /** Czy oglądająca osoba może rozpatrzyć poprawki i zatwierdzić ten miesiąc. */
  canDecide: z.boolean(),
});
export type Timesheet = z.infer<typeof Timesheet>;

export const TeamTimesheet = TimesheetSummary.extend({
  employee: TeamEmployee,
  pendingCorrections: z.number().int().min(0),
  canDecide: z.boolean(),
});
export type TeamTimesheet = z.infer<typeof TeamTimesheet>;

/** Miesiąc osób w zakresie `timotime.entries.approve`. */
export const TeamTimesheetList = TimesheetPeriod.extend({
  ended: z.boolean(),
  persons: z.array(TeamTimesheet),
});
export type TeamTimesheetList = z.infer<typeof TeamTimesheetList>;

/** Format pliku raportu do pobrania: CSV, Excel (XLSX) albo PDF. */
export const REPORT_FILE_FORMATS = ["csv", "xlsx", "pdf"] as const;
export const ReportFileFormat = z.enum(REPORT_FILE_FORMATS);
export type ReportFileFormat = z.infer<typeof ReportFileFormat>;

/** Plik raportu miesiąca (XLSX, PDF albo CSV): jeden wiersz na osobę (`SUMMARY`) albo na osobę i dzień (`DAYS`). */
export const TimesheetExportQuery = z.object({ rows: z.enum(["SUMMARY", "DAYS"]).default("SUMMARY") });
export type TimesheetExportQuery = z.infer<typeof TimesheetExportQuery>;

export const MAX_CORRECTION_HOURS = 24;
/** Tyle pełnych miesięcy wstecz można zgłosić poprawkę. */
export const CORRECTION_LOOKBACK_MONTHS = 12;

const CorrectionReason = z
  .string()
  .trim()
  .min(1, "Napisz, dlaczego zgłaszasz poprawkę")
  .max(500, "Powód może mieć co najwyżej 500 znaków");
const CorrectionInstant = z.iso.datetime({ offset: true, error: "Podaj poprawną datę i godzinę (ISO 8601)" });
const CorrectionNote = z.string().trim().max(500, "Notatka może mieć co najwyżej 500 znaków").nullable();

function checkCorrectionTimes(value: { startedAt: string; endedAt: string }, ctx: z.RefinementCtx) {
  const minutes = (Date.parse(value.endedAt) - Date.parse(value.startedAt)) / 60_000;
  if (minutes <= 0) {
    ctx.addIssue({ code: "custom", path: ["endedAt"], message: "Koniec musi być po początku" });
  } else if (minutes > MAX_CORRECTION_HOURS * 60) {
    ctx.addIssue({
      code: "custom",
      path: ["endedAt"],
      message: `Wpis może trwać co najwyżej ${MAX_CORRECTION_HOURS} godziny`,
    });
  }
}

export const CreateTimeCorrectionInput = z.discriminatedUnion("action", [
  z
    .strictObject({
      action: z.literal("ADD"),
      kind: TimeEntryKind,
      startedAt: CorrectionInstant,
      endedAt: CorrectionInstant,
      note: CorrectionNote.optional(),
      reason: CorrectionReason,
    })
    .superRefine(checkCorrectionTimes),
  z
    .strictObject({
      action: z.literal("CHANGE"),
      entryId: z.uuid(),
      kind: TimeEntryKind,
      startedAt: CorrectionInstant,
      endedAt: CorrectionInstant,
      /** Bez pola notatka zostaje, `null` ją usuwa. */
      note: CorrectionNote.optional(),
      reason: CorrectionReason,
    })
    .superRefine(checkCorrectionTimes),
  z.strictObject({ action: z.literal("REMOVE"), entryId: z.uuid(), reason: CorrectionReason }),
]);
export type CreateTimeCorrectionInput = z.infer<typeof CreateTimeCorrectionInput>;

export const DecideTimeCorrectionInput = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("ACCEPT") }),
  z.strictObject({
    decision: z.literal("REJECT"),
    note: z
      .string()
      .trim()
      .min(1, "Napisz, dlaczego odrzucasz poprawkę")
      .max(500, "Powód może mieć co najwyżej 500 znaków"),
  }),
]);
export type DecideTimeCorrectionInput = z.infer<typeof DecideTimeCorrectionInput>;

export const MAX_APPROVED_TIMESHEETS = 100;
export const ApproveTimesheetsInput = z.strictObject({
  employeeIds: z
    .array(z.uuid())
    .min(1, "Wybierz co najmniej jedną osobę")
    .max(MAX_APPROVED_TIMESHEETS, `Naraz można zatwierdzić co najwyżej ${MAX_APPROVED_TIMESHEETS} osób`),
});
export type ApproveTimesheetsInput = z.infer<typeof ApproveTimesheetsInput>;

/** `NOT_ALLOWED`: osoba spoza zakresu albo własny miesiąc bez zakresu całej firmy. */
export const TIMESHEET_APPROVAL_OUTCOMES = ["APPROVED", "ALREADY_APPROVED", "BLOCKED", "NOT_ALLOWED"] as const;
export const ApproveTimesheetsResult = z.object({
  results: z.array(
    z.object({
      employeeId: z.string(),
      outcome: z.enum(TIMESHEET_APPROVAL_OUTCOMES),
      blockers: z.array(TimesheetBlocker),
    }),
  ),
});
export type ApproveTimesheetsResult = z.infer<typeof ApproveTimesheetsResult>;

export const ReopenTimesheetInput = z.strictObject({
  reason: z
    .string()
    .trim()
    .min(1, "Napisz, dlaczego otwierasz miesiąc ponownie")
    .max(500, "Powód może mieć co najwyżej 500 znaków"),
});
export type ReopenTimesheetInput = z.infer<typeof ReopenTimesheetInput>;

export * from "./permissions.js";
