import "server-only";
import {
  timotimeTimesheetApproved,
  timotimeTimesheetReopened,
  timotimeTimesheetResourceId,
} from "@monorise-team/events";
import { can, scopeOf } from "@monorise-team/permissions";
import type { DirectoryEmployee } from "@monorise-team/sdk";
import {
  TIMOTIME_PERMISSIONS,
  TimesheetDay,
  type ApproveTimesheetsInput,
  type ApproveTimesheetsResult,
  type ReopenTimesheetInput,
  type ReportFileFormat,
  type TeamEmployee,
  type TeamTimesheet,
  type TeamTimesheetList,
  type TimeCorrection,
  type Timesheet,
  type TimesheetBlocker,
  type TimesheetExportQuery,
  type TimesheetState,
  type TimesheetTotals,
} from "@timotime/contracts";
import {
  lockEmployeeTime,
  uuidv7,
  withTeamScope,
  withTimesheetApproval,
  type Prisma,
  type TeamScope,
  type TimeCorrectionModel as TimeCorrectionRow,
  type TimeEntryModel as TimeEntryRow,
  type TimesheetModel as TimesheetRow,
  type Tx,
} from "@timotime/db";
import { expandAbsenceDatesInRange } from "./absences";
import { ApiFailure } from "./api";
import { recordAuditEntry, type AuditEntryOptions } from "./audit-log";
import type { Caller } from "./auth";
import { getCompanyCalendarCache } from "./company-calendar";
import { getDb } from "./db";
import { flushOutbox, TIMOTIME_EVENT_SOURCE, writeOutboxEnvelope } from "./outbox";
import { assertPermissionScope, assertTeamReadScope, assertTimePermission, type GrantedScope } from "./permissions";
import { parseLocalDate, type LocalDateString, type WorkSchedule } from "./reminders-rules";
import { reportFileResponse } from "./report-file";
import { formatMonthPeriodLabel, type ReportTable } from "./report-table";
import {
  compareTeamEmployees,
  loadDirectoryEmployees,
  requireTeamTimeZone,
  resolveTeamDbScope,
  toTeamEmployee,
  UNKNOWN_EMPLOYEE,
} from "./team-entries";
import { serializeTimeEntry } from "./time-entries";
import { buildTimesheetDays, timesheetPeriod, timesheetTotals, type TimesheetPeriod } from "./timesheet-rules";

/**
 * Miesiąc czasu pracy (K-11, ADR-0122): podsumowanie osoby i zespołu, zatwierdzanie, ponowne otwarcie i pliki raportu.
 * Poprawki wpisów są w `time-corrections.ts`.
 */

export const TIMESHEET_RESOURCE_TYPE = "timesheet" as const;
export const TIMESHEET_REOPENED_ACTION = "timotime.timesheet.reopened" as const;
export const TIMESHEET_EXPORTED_ACTION = "timotime.timesheet.exported" as const;

const PERSON_NOT_FOUND_MESSAGE = "Nie ma takiej osoby w Twoim zakresie";

export interface TimesheetOptions {
  readonly now?: Date;
  readonly audit?: AuditEntryOptions;
}

export function serializeCorrection(row: TimeCorrectionRow): TimeCorrection {
  return {
    id: row.id,
    employeeId: row.employeeId,
    action: row.action,
    entryId: row.entryId,
    original:
      row.originalKind && row.originalStartedAt && row.originalEndedAt
        ? {
            kind: row.originalKind,
            startedAt: row.originalStartedAt.toISOString(),
            endedAt: row.originalEndedAt.toISOString(),
          }
        : null,
    proposed:
      row.kind && row.startedAt && row.endedAt
        ? {
            kind: row.kind,
            startedAt: row.startedAt.toISOString(),
            endedAt: row.endedAt.toISOString(),
            note: row.note,
          }
        : null,
    reason: row.reason,
    status: row.status,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionNote: row.decisionNote,
    createdAt: row.createdAt.toISOString(),
  };
}

// ── Miesiąc i dane osób ─────────────────────────────────────────────────────

/** Miesiąc w strefie firmy; przyszłego nie pokazujemy, bo nic w nim jeszcze nie ma. */
async function requirePeriod(organizationId: string, month: string, now: Date): Promise<TimesheetPeriod> {
  const period = timesheetPeriod(month, await requireTeamTimeZone(organizationId));
  if (!period || period.start > now) {
    const message = period ? "Ten miesiąc jeszcze się nie zaczął" : "Nie ma takiego miesiąca";
    throw new ApiFailure(422, "VALIDATION_FAILED", message, [{ field: "month", message }]);
  }
  return period;
}

function companyDaysOff(organizationId: string, period: TimesheetPeriod): Promise<ReadonlySet<LocalDateString>> {
  return getCompanyCalendarCache().getDayOffDates({ organizationId, year: parseLocalDate(period.from).year });
}

interface MonthRows {
  readonly entries: TimeEntryRow[];
  readonly corrections: TimeCorrectionRow[];
  timesheet: TimesheetRow | null;
  absentDates: ReadonlySet<LocalDateString>;
}

const noRows = (): MonthRows => ({ entries: [], corrections: [], timesheet: null, absentDates: new Set() });

/** Wiersze miesiąca osób z zakresu transakcji, pogrupowane po pracowniku. */
async function loadMonthRows(
  tx: Tx,
  organizationId: string,
  period: TimesheetPeriod,
  employeeIds: readonly string[] | null,
): Promise<ReadonlyMap<string, MonthRows>> {
  const filter = { organizationId, ...(employeeIds ? { employeeId: { in: [...employeeIds] } } : {}) };
  const entries = await tx.timeEntry.findMany({
    where: {
      ...filter,
      startedAt: { lt: period.end },
      OR: [{ endedAt: null }, { endedAt: { gt: period.start } }],
    },
    orderBy: { startedAt: "asc" },
  });
  const corrections = await tx.timeCorrection.findMany({
    where: {
      ...filter,
      OR: [
        { startedAt: { lt: period.end }, endedAt: { gt: period.start } },
        { originalStartedAt: { lt: period.end }, originalEndedAt: { gt: period.start } },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const timesheets = await tx.timesheet.findMany({ where: { ...filter, month: period.key } });
  const absences = await tx.employeeAbsence.findMany({
    where: { ...filter, startDate: { lte: period.to }, endDate: { gte: period.from } },
    select: { employeeId: true, startDate: true, endDate: true },
  });

  const result = new Map<string, MonthRows>();
  const of = (employeeId: string) => {
    const rows = result.get(employeeId) ?? noRows();
    result.set(employeeId, rows);
    return rows;
  };
  for (const row of entries) of(row.employeeId).entries.push(row);
  for (const row of corrections) of(row.employeeId).corrections.push(row);
  for (const row of timesheets) of(row.employeeId).timesheet = row;
  for (const [id, dates] of expandAbsenceDatesInRange(absences, period.from, period.to)) of(id).absentDates = dates;
  return result;
}

interface MonthSummary {
  readonly state: TimesheetState;
  readonly revision: number | null;
  readonly approvedAt: string | null;
  readonly reopenedAt: string | null;
  readonly reopenReason: string | null;
  readonly hasWorkSchedule: boolean;
  readonly days: TimesheetDay[];
  readonly totals: TimesheetTotals;
  readonly blockers: TimesheetBlocker[];
}

interface MonthContext {
  readonly period: TimesheetPeriod;
  readonly daysOff: ReadonlySet<LocalDateString>;
  readonly now: Date;
}

const pendingOf = (rows: MonthRows) => rows.corrections.filter((row) => row.status === "PENDING");

/** Zatwierdzony miesiąc pokazujemy z zapisanych dni, każdy inny liczymy z bieżących danych. */
function summarizeMonth(rows: MonthRows, schedule: WorkSchedule | null, context: MonthContext): MonthSummary {
  const { period, now } = context;
  const { timesheet } = rows;
  const history = {
    revision: timesheet?.revision ?? null,
    approvedAt: timesheet?.approvedAt.toISOString() ?? null,
    reopenedAt: timesheet?.reopenedAt?.toISOString() ?? null,
    reopenReason: timesheet?.reopenReason ?? null,
  };
  if (timesheet?.status === "APPROVED") {
    const days = TimesheetDay.array().parse(timesheet.days);
    return {
      state: "APPROVED",
      ...history,
      hasWorkSchedule: true,
      days,
      totals: timesheetTotals(days),
      blockers: [],
    };
  }

  const ended = period.end <= now;
  const days = buildTimesheetDays({
    period,
    entries: rows.entries,
    schedule,
    companyDaysOff: context.daysOff,
    absentDates: rows.absentDates,
    now,
  });
  const blockers: TimesheetBlocker[] = [];
  if (!ended) blockers.push("MONTH_NOT_ENDED");
  if (!schedule) blockers.push("NO_WORK_SCHEDULE");
  if (rows.entries.some((entry) => entry.endedAt === null)) blockers.push("OPEN_ENTRY");
  if (pendingOf(rows).length > 0) blockers.push("PENDING_CORRECTIONS");
  return {
    state: timesheet ? "REOPENED" : ended ? "OPEN" : "IN_PROGRESS",
    ...history,
    hasWorkSchedule: schedule !== null,
    days,
    totals: timesheetTotals(days),
    blockers,
  };
}

function periodFields({ period, now }: MonthContext) {
  return {
    month: period.key,
    from: period.from,
    to: period.to,
    previousMonth: period.previousKey,
    nextMonth: period.end <= now ? period.nextKey : null,
    timeZone: period.timeZone,
  };
}

/** Miesiąc jednej osoby. Zakres sprawdza wywołujący. */
async function loadTimesheet(
  caller: Caller,
  employeeId: string,
  month: string,
  canDecide: boolean,
  now: Date,
): Promise<Timesheet> {
  const { organizationId } = caller;
  const period = await requirePeriod(organizationId, month, now);
  const [daysOff, directory, rowsByEmployee] = await Promise.all([
    companyDaysOff(organizationId, period),
    loadDirectoryEmployees(organizationId, [employeeId]),
    withTeamScope(getDb(), caller, { type: "EMPLOYEES", employeeIds: [employeeId] }, (tx) =>
      loadMonthRows(tx, organizationId, period, [employeeId]),
    ),
  ]);
  const person = directory.get(employeeId);
  const rows = rowsByEmployee.get(employeeId) ?? noRows();
  if (!person && !rowsByEmployee.has(employeeId)) {
    throw new ApiFailure(404, "NOT_FOUND", PERSON_NOT_FOUND_MESSAGE);
  }
  const context = { period, daysOff, now };
  return {
    ...periodFields(context),
    ...summarizeMonth(rows, person?.effectiveWorkSchedule ?? null, context),
    employee: person ? toTeamEmployee(person) : UNKNOWN_EMPLOYEE(employeeId),
    entries: rows.entries.map(serializeTimeEntry),
    corrections: rows.corrections.map(serializeCorrection),
    canDecide,
  };
}

/** Własny miesiąc (`GET /api/v1/time/months/{month}`). */
export async function getMyTimesheet(
  caller: Caller,
  month: string,
  options: TimesheetOptions = {},
): Promise<Timesheet> {
  const snapshot = await assertTimePermission(caller, TIMOTIME_PERMISSIONS.keys["entries.read_own"]);
  const approval = scopeOf(snapshot, TIMOTIME_PERMISSIONS.keys["entries.approve"]);
  return loadTimesheet(caller, caller.employeeId, month, approval.type === "ORGANIZATION", options.now ?? new Date());
}

// ── Zakres zatwierdzającej osoby ────────────────────────────────────────────

export interface ApprovalScope {
  readonly scope: GrantedScope;
  /** `null`, gdy w zakresie nie ma żadnych osób. */
  readonly dbScope: TeamScope | null;
  readonly canExport: boolean;
}

/** Zakres `timotime.entries.approve` zalogowanej osoby. */
export async function requireApprovalScope(caller: Caller): Promise<ApprovalScope> {
  const { scope, snapshot } = await assertPermissionScope(
    caller,
    TIMOTIME_PERMISSIONS.keys["entries.approve"],
    "Brak uprawnienia do zatwierdzania czasu pracy",
  );
  return {
    scope,
    dbScope: await resolveTeamDbScope(caller.organizationId, scope),
    canExport: can(snapshot, TIMOTIME_PERMISSIONS.keys["reports.export"]),
  };
}

/**
 * Czyje miesiące osoba ogląda: zatwierdzająca te ze swojego zakresu, a operator w trybie wsparcia (ADR-0119) te
 * z zakresu podglądu, bo zatwierdzać nie może.
 */
async function requireMonthsScope(caller: Caller): Promise<Pick<ApprovalScope, "scope" | "dbScope">> {
  if (!caller.support) return requireApprovalScope(caller);
  const scope = await assertTeamReadScope(caller);
  return { scope, dbScope: await resolveTeamDbScope(caller.organizationId, scope) };
}

function isInScope(dbScope: TeamScope | null, employeeId: string): boolean {
  return dbScope?.type === "ALL" || (dbScope?.type === "EMPLOYEES" && dbScope.employeeIds.includes(employeeId));
}

/**
 * Własny miesiąc i własne poprawki rozpatruje tylko osoba z zakresem całej firmy, żeby kierownik działu nie zatwierdzał
 * sam siebie, a mała firma z jedną osobą zarządzającą się nie zablokowała. Operator w trybie wsparcia nie decyduje nigdy.
 */
export function canDecideFor(caller: Caller, scope: GrantedScope, employeeId: string): boolean {
  if (caller.support) return false;
  return employeeId !== caller.employeeId || scope.type === "ORGANIZATION";
}

export function assertCanDecideFor(caller: Caller, scope: GrantedScope, employeeId: string): void {
  if (!canDecideFor(caller, scope, employeeId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Własny czas pracy zatwierdza inna osoba z uprawnieniem");
  }
}

// ── Miesiące zespołu ────────────────────────────────────────────────────────

interface TeamMonth {
  readonly context: MonthContext;
  readonly persons: readonly (MonthSummary & {
    readonly employee: TeamEmployee;
    readonly pendingCorrections: number;
  })[];
}

/**
 * Osoby w zakresie: pracujące z kontem Monorise (jak w przypomnieniach) oraz byłe, które mają w tym miesiącu wpisy,
 * poprawki albo zatwierdzenie.
 */
async function loadTeamMonth(caller: Caller, dbScope: TeamScope | null, month: string, now: Date): Promise<TeamMonth> {
  const { organizationId } = caller;
  const period = await requirePeriod(organizationId, month, now);
  if (!dbScope) return { context: { period, daysOff: new Set(), now }, persons: [] };

  const employeeIds = dbScope.type === "EMPLOYEES" ? dbScope.employeeIds : null;
  const [daysOff, directory, rowsByEmployee] = await Promise.all([
    companyDaysOff(organizationId, period),
    loadDirectoryEmployees(organizationId, employeeIds),
    withTeamScope(getDb(), caller, dbScope, (tx) => loadMonthRows(tx, organizationId, period, employeeIds)),
  ]);
  const context = { period, daysOff, now };
  const ids = new Set<string>();
  for (const person of directory.values()) if (person.status === "ACTIVE" && person.accountId) ids.add(person.id);
  for (const [id, rows] of rowsByEmployee) {
    if (rows.entries.length > 0 || rows.corrections.length > 0 || rows.timesheet) ids.add(id);
  }
  const persons = [...ids].map((id) => {
    const person = directory.get(id);
    const rows = rowsByEmployee.get(id) ?? noRows();
    return {
      employee: person ? toTeamEmployee(person) : UNKNOWN_EMPLOYEE(id),
      pendingCorrections: pendingOf(rows).length,
      ...summarizeMonth(rows, person?.effectiveWorkSchedule ?? null, context),
    };
  });
  persons.sort((a, b) => compareTeamEmployees(a.employee, b.employee));
  return { context, persons };
}

/** Miesiąc osób w zakresie zatwierdzania (`GET /api/v1/team/months/{month}`). */
export async function listTeamTimesheets(
  caller: Caller,
  month: string,
  options: TimesheetOptions = {},
): Promise<TeamTimesheetList> {
  const { scope, dbScope } = await requireMonthsScope(caller);
  const { context, persons } = await loadTeamMonth(caller, dbScope, month, options.now ?? new Date());
  return {
    ...periodFields(context),
    ended: context.period.end <= context.now,
    persons: persons.map(({ days: _days, ...person }): TeamTimesheet => ({
      ...person,
      canDecide: canDecideFor(caller, scope, person.employee.id),
    })),
  };
}

/** Miesiąc jednej osoby z zakresu (`GET /api/v1/team/months/{month}/employees/{employeeId}`). */
export async function getTeamTimesheet(
  caller: Caller,
  month: string,
  employeeId: string,
  options: TimesheetOptions = {},
): Promise<Timesheet> {
  const { scope, dbScope } = await requireMonthsScope(caller);
  if (!isInScope(dbScope, employeeId)) throw new ApiFailure(404, "NOT_FOUND", PERSON_NOT_FOUND_MESSAGE);
  return loadTimesheet(caller, employeeId, month, canDecideFor(caller, scope, employeeId), options.now ?? new Date());
}

// ── Zatwierdzanie i ponowne otwarcie ────────────────────────────────────────

type ApprovalResult = ApproveTimesheetsResult["results"][number];

/**
 * Zatwierdza miesiąc jednej osoby: pod wyłączną blokadą jej czasu pracy liczy dni od nowa, zapisuje migawkę i zdarzenie
 * dla HiraHR w jednej transakcji. Wpis zmieniany w tym samym czasie czeka i trafia na zamknięty miesiąc.
 */
async function approveTimesheet(
  caller: Caller,
  person: DirectoryEmployee,
  context: MonthContext,
): Promise<ApprovalResult> {
  const { organizationId } = caller;
  const { period, now } = context;
  const employeeId = person.id;
  return withTimesheetApproval(getDb(), caller, employeeId, async (tx): Promise<ApprovalResult> => {
    await lockEmployeeTime(tx, organizationId, employeeId);
    const rows = (await loadMonthRows(tx, organizationId, period, [employeeId])).get(employeeId) ?? noRows();
    // Po odejściu osoby konto może zniknąć z katalogu, a jej wpisy dalej je mają
    const accountId = person.accountId ?? rows.timesheet?.accountId ?? rows.entries[0]?.accountId;
    if (!accountId) return { employeeId, outcome: "NOT_ALLOWED", blockers: [] };
    const month = summarizeMonth(rows, person.effectiveWorkSchedule, context);
    if (month.state === "APPROVED") return { employeeId, outcome: "ALREADY_APPROVED", blockers: [] };
    if (month.blockers.length > 0) return { employeeId, outcome: "BLOCKED", blockers: month.blockers };

    const revision = (rows.timesheet?.revision ?? 0) + 1;
    const resourceVersion = (rows.timesheet?.resourceVersion ?? 0) + 1;
    const approval = {
      status: "APPROVED" as const,
      revision,
      resourceVersion,
      timeZone: period.timeZone,
      periodStart: period.start,
      periodEnd: period.end,
      days: month.days as Prisma.InputJsonArray,
      totals: month.totals as Prisma.InputJsonObject,
      approvedByAccountId: caller.accountId,
      approvedAt: now,
    };
    if (rows.timesheet) {
      await tx.timesheet.update({
        where: { organizationId_employeeId_month: { organizationId, employeeId, month: period.key } },
        data: { ...approval, reopenedByAccountId: null, reopenedAt: null, reopenReason: null },
      });
    } else {
      await tx.timesheet.create({ data: { organizationId, employeeId, accountId, month: period.key, ...approval } });
    }
    await writeOutboxEnvelope(
      tx,
      organizationId,
      timotimeTimesheetApproved.create({
        id: uuidv7(),
        source: TIMOTIME_EVENT_SOURCE,
        organizationId,
        resourceType: TIMESHEET_RESOURCE_TYPE,
        resourceId: timotimeTimesheetResourceId(employeeId, period.key),
        resourceVersion,
        occurredAt: now,
        data: { employeeId, month: period.key, revision, days: month.days, totals: month.totals },
      }),
    );
    return { employeeId, outcome: "APPROVED", blockers: [] };
  });
}

/**
 * Zatwierdza miesiąc wskazanych osób (`POST /api/v1/team/months/{month}/approve`). Każda osoba ma osobną transakcję
 * i osobny wynik, więc blokada u jednej nie zatrzymuje pozostałych.
 */
export async function approveTimesheets(
  caller: Caller,
  month: string,
  input: ApproveTimesheetsInput,
  options: TimesheetOptions = {},
): Promise<ApproveTimesheetsResult> {
  const now = options.now ?? new Date();
  const { scope, dbScope } = await requireApprovalScope(caller);
  const { organizationId } = caller;
  const period = await requirePeriod(organizationId, month, now);
  const requested = [...new Set(input.employeeIds)];
  const [daysOff, directory] = await Promise.all([
    companyDaysOff(organizationId, period),
    loadDirectoryEmployees(
      organizationId,
      requested.filter((id) => isInScope(dbScope, id) && canDecideFor(caller, scope, id)),
    ),
  ]);

  const results: ApprovalResult[] = [];
  for (const employeeId of requested) {
    const person = directory.get(employeeId);
    results.push(
      person
        ? await approveTimesheet(caller, person, { period, daysOff, now })
        : { employeeId, outcome: "NOT_ALLOWED", blockers: [] },
    );
  }
  if (results.some((result) => result.outcome === "APPROVED")) await flushOutbox({ organizationId });
  return { results };
}

/**
 * Otwiera zatwierdzony miesiąc ponownie (`POST /api/v1/team/months/{month}/employees/{employeeId}/reopen`). Powód
 * trafia do wiersza miesiąca i dziennika firmy w Core, a do zdarzenia nie.
 */
export async function reopenTimesheet(
  caller: Caller,
  month: string,
  employeeId: string,
  input: ReopenTimesheetInput,
  options: TimesheetOptions = {},
): Promise<Timesheet> {
  const now = options.now ?? new Date();
  const { organizationId } = caller;
  const { scope, dbScope } = await requireApprovalScope(caller);
  if (!isInScope(dbScope, employeeId)) throw new ApiFailure(404, "NOT_FOUND", PERSON_NOT_FOUND_MESSAGE);
  assertCanDecideFor(caller, scope, employeeId);
  const period = await requirePeriod(organizationId, month, now);

  const resourceId = timotimeTimesheetResourceId(employeeId, period.key);
  const where = { organizationId_employeeId_month: { organizationId, employeeId, month: period.key } };
  const notApproved = () => new ApiFailure(409, "CONFLICT", "Ten miesiąc nie jest zatwierdzony");

  const approved = await withTeamScope(getDb(), caller, { type: "EMPLOYEES", employeeIds: [employeeId] }, (tx) =>
    tx.timesheet.findUnique({ where, select: { status: true, revision: true, resourceVersion: true } }),
  );
  if (approved?.status !== "APPROVED") throw notApproved();
  const { revision } = approved;
  const resourceVersion = approved.resourceVersion + 1;

  // Najpierw dziennik firmy: bez zapisanego powodu miesiąc się nie otworzy.
  await recordAuditEntry(
    {
      organizationId,
      action: TIMESHEET_REOPENED_ACTION,
      resourceType: TIMESHEET_RESOURCE_TYPE,
      resourceId,
      actorAccountId: caller.accountId,
      metadata: { employeeId, month: period.key, revision, reason: input.reason },
    },
    { ...options.audit, required: true },
  );
  await withTimesheetApproval(getDb(), caller, employeeId, async (tx) => {
    await lockEmployeeTime(tx, organizationId, employeeId);
    // Wersja wyklucza równoległe otwarcie i ponowne zatwierdzenie w międzyczasie
    const { count } = await tx.timesheet.updateMany({
      where: {
        organizationId,
        employeeId,
        month: period.key,
        status: "APPROVED",
        resourceVersion: approved.resourceVersion,
      },
      data: {
        status: "REOPENED",
        resourceVersion,
        reopenedByAccountId: caller.accountId,
        reopenedAt: now,
        reopenReason: input.reason,
      },
    });
    if (count !== 1) throw notApproved();
    await writeOutboxEnvelope(
      tx,
      organizationId,
      timotimeTimesheetReopened.create({
        id: uuidv7(),
        source: TIMOTIME_EVENT_SOURCE,
        organizationId,
        resourceType: TIMESHEET_RESOURCE_TYPE,
        resourceId,
        resourceVersion,
        occurredAt: now,
        data: { employeeId, month: period.key, revision },
      }),
    );
  });
  await flushOutbox({ organizationId });
  return loadTimesheet(caller, employeeId, month, true, now);
}

// ── Pliki raportu (XLSX, PDF, CSV) ──────────────────────────────────────────

const STATE_LABELS: Readonly<Record<TimesheetState, string>> = {
  IN_PROGRESS: "trwa",
  OPEN: "do zatwierdzenia",
  APPROVED: "zatwierdzony",
  REOPENED: "otwarty ponownie",
};

/** Wspólna tabela raportu miesiąca zespołu dla plików CSV, XLSX i PDF. */
export function teamTimesheetsReportTable(
  { context, persons }: Pick<TeamMonth, "context" | "persons">,
  rows: TimesheetExportQuery["rows"],
): ReportTable {
  const monthLabel = formatMonthPeriodLabel(context.period.key);
  if (rows === "DAYS") {
    return {
      title: "Czas pracy zespołu",
      subtitle: `${monthLabel}, dzień po dniu`,
      fileName: `czas-pracy-${context.period.key}-dni`,
      columns: [
        { label: "Nazwisko", type: "text" },
        { label: "Imię", type: "text" },
        { label: "Data", type: "date" },
        { label: "Stan miesiąca", type: "value" },
        { label: "Czas pracy", type: "minutes" },
        { label: "Norma", type: "minutes" },
        { label: "Nadgodziny", type: "minutes" },
        { label: "Godziny nocne", type: "minutes" },
        { label: "Dzień wolny", type: "flag" },
        { label: "Nieobecność", type: "flag" },
      ],
      rows: persons.flatMap((person) =>
        person.days.map((day) => [
          person.employee.lastName,
          person.employee.firstName,
          day.date,
          STATE_LABELS[person.state],
          day.workMinutes,
          day.normMinutes,
          day.overtimeMinutes,
          day.nightMinutes,
          day.dayOff,
          day.absent,
        ]),
      ),
    };
  }
  return {
    title: "Czas pracy zespołu",
    subtitle: monthLabel,
    fileName: `czas-pracy-${context.period.key}`,
    columns: [
      { label: "Nazwisko", type: "text" },
      { label: "Imię", type: "text" },
      { label: "Miesiąc", type: "value" },
      { label: "Stan miesiąca", type: "value" },
      { label: "Czas pracy", type: "minutes" },
      { label: "Norma", type: "minutes" },
      { label: "Nadgodziny", type: "minutes" },
      { label: "Godziny nocne", type: "minutes" },
      { label: "Praca w dni wolne", type: "minutes" },
      { label: "Dni nieobecności", type: "count" },
    ],
    rows: persons.map((person) => [
      person.employee.lastName,
      person.employee.firstName,
      context.period.key,
      STATE_LABELS[person.state],
      person.totals.workMinutes,
      person.totals.normMinutes,
      person.totals.overtimeMinutes,
      person.totals.nightMinutes,
      person.totals.dayOffWorkMinutes,
      person.totals.absentDays,
    ]),
  };
}

export interface TimesheetExportOptions extends TimesheetOptions {
  readonly format?: ReportFileFormat;
}

/**
 * Plik raportu miesiąca zespołu (`GET /api/v1/team/months/{month}/{csv|xlsx|pdf}`) dla firm bez HiraHR. Wymaga też
 * `timotime.reports.export`, a pobranie jest wpisem w dzienniku firmy.
 */
export async function exportTeamTimesheets(
  caller: Caller,
  month: string,
  query: TimesheetExportQuery,
  options: TimesheetExportOptions = {},
): Promise<Response> {
  const { scope, dbScope, canExport } = await requireApprovalScope(caller);
  if (!canExport) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do eksportu raportów czasu pracy");
  }
  const now = options.now ?? new Date();
  const format = options.format ?? "csv";
  const team = await loadTeamMonth(caller, dbScope, month, now);
  const { key, timeZone } = team.context.period;
  await recordAuditEntry(
    {
      organizationId: caller.organizationId,
      action: TIMESHEET_EXPORTED_ACTION,
      resourceType: "timesheet_month",
      resourceId: key,
      actorAccountId: caller.accountId,
      metadata: { month: key, rows: query.rows, format, scope: scope.type, persons: team.persons.length },
    },
    options.audit,
  );
  return reportFileResponse(teamTimesheetsReportTable(team, query.rows), format, {
    caller,
    timeZone,
    generatedAt: now,
  });
}
