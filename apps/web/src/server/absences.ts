import "server-only";
import { withTeamScope, type PrismaClient } from "@timotime/db";
import type { AbsenceProvider } from "./reminders";
import { addDaysToLocalDate, type LocalDateString } from "./reminders-rules";

export interface AbsenceDateInterval {
  readonly employeeId: string;
  readonly startDate: LocalDateString;
  readonly endDate: LocalDateString;
}

/**
 * Rozwija zakresy nieobecności `[startDate, endDate]` (włącznie) przycięte do okna `[fromDate, toDate]`
 * na mapę `employeeId -> zbiór dat YYYY-MM-DD`, używaną przez reguły przypomnień.
 */
export function expandAbsenceDatesInRange(
  absences: readonly AbsenceDateInterval[],
  fromDate: LocalDateString,
  toDate: LocalDateString,
): Map<string, Set<LocalDateString>> {
  const result = new Map<string, Set<LocalDateString>>();
  if (fromDate > toDate) {
    return result;
  }

  for (const absence of absences) {
    const start = absence.startDate > fromDate ? absence.startDate : fromDate;
    const end = absence.endDate < toDate ? absence.endDate : toDate;
    if (start > end) {
      continue;
    }

    let dates = result.get(absence.employeeId);
    if (!dates) {
      dates = new Set<LocalDateString>();
      result.set(absence.employeeId, dates);
    }

    let cursor = start;
    while (cursor <= end) {
      dates.add(cursor);
      cursor = addDaysToLocalDate(cursor, 1);
    }
  }

  return result;
}

/**
 * Odczytuje aktywne nieobecności pracowników firmy nakładające się na `[fromDate, toDate]`
 * przez `withTeamScope(..., { type: "ALL" })` (RLS `absences_team_read_isolation`).
 */
export async function loadOrganizationAbsentDaysForReminders(
  db: PrismaClient,
  organizationId: string,
  employeeIds: readonly string[],
  range: { readonly fromDate: LocalDateString; readonly toDate: LocalDateString },
  systemAccountId: string,
): Promise<Map<string, Set<LocalDateString>>> {
  if (employeeIds.length === 0 || range.fromDate > range.toDate) {
    return new Map();
  }

  const rows = await withTeamScope(db, { organizationId, accountId: systemAccountId }, { type: "ALL" }, (tx) =>
    tx.employeeAbsence.findMany({
      where: {
        organizationId,
        employeeId: { in: [...employeeIds] },
        startDate: { lte: range.toDate },
        endDate: { gte: range.fromDate },
      },
      select: {
        employeeId: true,
        startDate: true,
        endDate: true,
      },
    }),
  );

  return expandAbsenceDatesInRange(rows, range.fromDate, range.toDate);
}

/**
 * Dostawca nieobecności dla zadania przypomnień oparty o tabelę `public.employee_absences`
 * zsynchronizowaną z kanału zdarzeń Core (integracja K-05 z HiraHR).
 */
export function createDbAbsenceProvider(resolveDb: () => PrismaClient, systemAccountId: string): AbsenceProvider {
  return {
    getAbsentDaysForOrganization({ organizationId, employeeIds, fromDate, toDate }) {
      return loadOrganizationAbsentDaysForReminders(
        resolveDb(),
        organizationId,
        employeeIds,
        { fromDate, toDate },
        systemAccountId,
      );
    },
  };
}
