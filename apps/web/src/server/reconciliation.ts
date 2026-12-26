import "server-only";
import { can, type PermissionSnapshot } from "@monorise-team/permissions";
import {
  TIMOTIME_PERMISSIONS,
  type ReconciliationFlag,
  type ReconciliationPerson,
  type ReconciliationQuery,
  type ReconciliationReport,
  type ReportFileFormat,
} from "@timotime/contracts";
import { withTeamScope } from "@timotime/db";
import { ApiFailure } from "./api";
import { recordAuditEntry, type AuditEntryOptions } from "./audit-log";
import type { Caller } from "./auth";
import { reportTableToCsv } from "./csv";
import { getDb } from "./db";
import { assertPermissionScope, type GrantedScope } from "./permissions";
import {
  buildPersonDays,
  computeDailyWorkMinutes,
  listPeriodDates,
  parseReconciliationPeriod,
  RECONCILIATION_WORK_KINDS,
  totalsOf,
} from "./reconciliation-rules";
import { addDaysToLocalDate, getZonedDateTimeParts, localStartOfDayUtc } from "./reminders-rules";
import { reportFileResponse } from "./report-file";
import { formatReconciliationPeriodLabel, type ReportTable } from "./report-table";
import {
  compareTeamEmployees,
  loadTeamEmployees,
  resolveTeamDbScope,
  resolveTeamTimeZone,
  UNKNOWN_EMPLOYEE,
} from "./team-entries";

export const RECONCILIATION_EXPORTED_ACTION = "timotime.report.reconciliation_exported" as const;

const PERIOD_NOT_FOUND_MESSAGE = "Nie ma takiego tygodnia ani miesiąca";

export interface ReconciliationOptions {
  readonly now?: Date;
  readonly timeZone?: string;
}

function addDay(map: Map<string, Map<string, number>>, employeeId: string, date: string, minutes: number) {
  const days = map.get(employeeId) ?? new Map<string, number>();
  days.set(date, minutes);
  map.set(employeeId, days);
}

/**
 * Wylicza raport dla osoby z `timotime.reports.reconciliation` w jej zakresie (cała firma albo poddrzewo
 * jednostek, jak widok zespołu). Osoby bez czasu pracy, czasu na zadaniach i nieobecności w okresie nie
 * pojawiają się w raporcie.
 */
async function buildReport(
  caller: Caller,
  query: ReconciliationQuery,
  scope: GrantedScope,
  options: ReconciliationOptions,
): Promise<ReconciliationReport> {
  const now = options.now ?? new Date();
  const timeZone = await resolveTeamTimeZone(caller.organizationId, options.timeZone);
  const period = parseReconciliationPeriod(query.period, getZonedDateTimeParts(now, timeZone).dateKey);
  if (!period) {
    throw new ApiFailure(422, "VALIDATION_FAILED", PERIOD_NOT_FOUND_MESSAGE, [
      { field: "period", message: PERIOD_NOT_FOUND_MESSAGE },
    ]);
  }
  const reportPeriod = {
    type: period.type,
    key: period.key,
    from: period.from,
    to: period.to,
    previousKey: period.previousKey,
    nextKey: period.nextKey,
  };

  const dbScope = await resolveTeamDbScope(caller.organizationId, scope);
  if (!dbScope) {
    return { period: reportPeriod, timeZone, persons: [], totals: totalsOf([]) };
  }

  const startUtc = localStartOfDayUtc(period.from, timeZone);
  const endUtc = localStartOfDayUtc(addDaysToLocalDate(period.to, 1), timeZone);
  const { entryRows, taskRows, absenceRows } = await withTeamScope(getDb(), caller, dbScope, async (tx) => {
    const employeeFilter = dbScope.type === "EMPLOYEES" ? { employeeId: { in: [...dbScope.employeeIds] } } : {};
    const entries = await tx.timeEntry.findMany({
      where: {
        ...employeeFilter,
        kind: { in: [...RECONCILIATION_WORK_KINDS] },
        startedAt: { lt: endUtc },
        OR: [{ endedAt: null }, { endedAt: { gt: startUtc } }],
      },
      select: { employeeId: true, kind: true, startedAt: true, endedAt: true },
    });
    const tasks = await tx.taskTimeDailyTotal.findMany({
      where: {
        organizationId: caller.organizationId,
        ...employeeFilter,
        workDate: { gte: period.from, lte: period.to },
      },
      select: { employeeId: true, workDate: true, minutes: true },
    });
    const absences = await tx.employeeAbsence.findMany({
      where: { ...employeeFilter, startDate: { lte: period.to }, endDate: { gte: period.from } },
      select: { employeeId: true, startDate: true, endDate: true },
    });
    return { entryRows: entries, taskRows: tasks, absenceRows: absences };
  });

  const dates = listPeriodDates(period);
  const work = computeDailyWorkMinutes(entryRows, period, timeZone, now);
  const tasks = new Map<string, Map<string, number>>();
  for (const row of taskRows) addDay(tasks, row.employeeId, row.workDate, row.minutes);
  const absences = new Map<string, Set<string>>();
  for (const row of absenceRows) {
    const set = absences.get(row.employeeId) ?? new Set<string>();
    for (const date of dates) if (date >= row.startDate && date <= row.endDate) set.add(date);
    absences.set(row.employeeId, set);
  }

  const daysByEmployee = new Map<string, ReturnType<typeof buildPersonDays>>();
  for (const employeeId of new Set([...work.keys(), ...tasks.keys(), ...absences.keys()])) {
    const days = buildPersonDays(dates, {
      work: work.get(employeeId),
      tasks: tasks.get(employeeId),
      absentDates: absences.get(employeeId),
    });
    if (days.length > 0) daysByEmployee.set(employeeId, days);
  }

  const employees = await loadTeamEmployees(caller.organizationId, [...daysByEmployee.keys()]);
  const persons: ReconciliationPerson[] = [...daysByEmployee].map(([employeeId, days]) => ({
    employee: employees.get(employeeId) ?? UNKNOWN_EMPLOYEE(employeeId),
    ...totalsOf(days),
    days,
  }));
  persons.sort((a, b) => compareTeamEmployees(a.employee, b.employee));

  return { period: reportPeriod, timeZone, persons, totals: totalsOf(persons) };
}

async function assertReconciliationScope(
  caller: Caller,
): Promise<{ scope: GrantedScope; snapshot: PermissionSnapshot }> {
  return assertPermissionScope(
    caller,
    TIMOTIME_PERMISSIONS.keys["reports.reconciliation"],
    "Brak uprawnienia do raportu obecności i czasu na zadaniach",
  );
}

/** Raport „Obecność a czas na zadaniach” za tydzień albo miesiąc (`GET /api/v1/reports/reconciliation`). */
export async function getReconciliationReport(
  caller: Caller,
  query: ReconciliationQuery,
  options: ReconciliationOptions = {},
): Promise<ReconciliationReport> {
  const { scope } = await assertReconciliationScope(caller);
  return buildReport(caller, query, scope, options);
}

const FLAG_COLUMNS: readonly ReconciliationFlag[] = ["WORK_WITHOUT_TASKS", "TASKS_OVER_WORK", "ABSENCE"];

/** Wspólna tabela raportu „Obecność a czas na zadaniach” (jeden wiersz na osobę i dzień). */
export function reconciliationReportTable(report: ReconciliationReport): ReportTable {
  const rows: (string | number | boolean)[][] = [];
  for (const person of report.persons) {
    for (const day of person.days) {
      rows.push([
        person.employee.lastName,
        person.employee.firstName,
        day.date,
        day.workMinutes,
        day.taskMinutes,
        day.differenceMinutes,
        ...FLAG_COLUMNS.map((flag) => day.flags.includes(flag)),
      ]);
    }
  }
  return {
    title: "Obecność a czas na zadaniach",
    subtitle: formatReconciliationPeriodLabel(report.period),
    fileName: `obecnosc-a-czas-na-zadaniach-${report.period.key}`,
    columns: [
      { label: "Nazwisko", type: "text" },
      { label: "Imię", type: "text" },
      { label: "Data", type: "date" },
      { label: "Czas pracy", type: "minutes" },
      { label: "Czas na zadaniach", type: "minutes" },
      { label: "Różnica", type: "minutes" },
      { label: "Praca bez czasu na zadaniach", type: "flag" },
      { label: "Zadania ponad czas pracy", type: "flag" },
      { label: "Nieobecność", type: "flag" },
    ],
    rows,
  };
}

/** Treść pliku CSV raportu: jeden wiersz na osobę i dzień. */
export function reconciliationCsv(report: ReconciliationReport): string {
  return reportTableToCsv(reconciliationReportTable(report));
}

/**
 * Plik raportu (`GET /api/v1/reports/reconciliation/{csv|xlsx|pdf}`). Wymaga też `timotime.reports.export` i zapisuje
 * w dzienniku Core, kto i za jaki okres pobrał raport, z formatem, rodzajem zakresu i liczbą osób, bez danych z raportu.
 */
export async function exportReconciliationFile(
  caller: Caller,
  query: ReconciliationQuery,
  format: ReportFileFormat,
  options: ReconciliationOptions & { audit?: AuditEntryOptions } = {},
): Promise<Response> {
  const { scope, snapshot } = await assertReconciliationScope(caller);
  if (!can(snapshot, TIMOTIME_PERMISSIONS.keys["reports.export"])) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do eksportu raportów czasu pracy");
  }
  const now = options.now ?? new Date();
  const report = await buildReport(caller, query, scope, { ...options, now });
  await recordAuditEntry(
    {
      organizationId: caller.organizationId,
      action: RECONCILIATION_EXPORTED_ACTION,
      resourceType: "report_period",
      resourceId: report.period.key,
      actorAccountId: caller.accountId,
      metadata: {
        report: "reconciliation",
        periodType: report.period.type,
        period: report.period.key,
        format,
        scope: scope.type,
        persons: report.persons.length,
      },
    },
    options.audit,
  );
  return reportFileResponse(reconciliationReportTable(report), format, {
    caller,
    timeZone: report.timeZone,
    generatedAt: now,
  });
}

/** Plik CSV raportu (`GET /api/v1/reports/reconciliation/csv`). */
export function exportReconciliationCsv(
  caller: Caller,
  query: ReconciliationQuery,
  options: ReconciliationOptions & { audit?: AuditEntryOptions } = {},
): Promise<Response> {
  return exportReconciliationFile(caller, query, "csv", options);
}
