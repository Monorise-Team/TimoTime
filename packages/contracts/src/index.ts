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
  /** Osoba ma też `timotime.reports.export` (plik CSV raportu). */
  exportReconciliation: z.boolean(),
});
export type Capabilities = z.infer<typeof Capabilities>;

export const Me = z.object({
  account: z.object({
    id: z.string(),
    email: z.string(),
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

export * from "./permissions.js";
