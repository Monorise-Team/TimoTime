import "server-only";
import type { AccessScope } from "@monorise-team/permissions";
import { paginate, type DirectoryEmployee } from "@monorise-team/sdk";
import {
  resolveEntriesRange,
  TIMOTIME_PERMISSIONS,
  type TeamAbsence,
  type TeamCurrentList,
  type TeamEmployee,
  type TeamTimeEntriesList,
  type TeamTimeEntry,
  type TimeEntriesQuery,
} from "@timotime/contracts";
import {
  withTeamScope,
  type EmployeeAbsenceModel as EmployeeAbsenceRow,
  type TeamScope,
  type TimeEntryModel as TimeEntryRow,
} from "@timotime/db";
import type { Caller } from "./auth";
import { getMachineCoreClient } from "./core";
import { getDb } from "./db";
import { assertTeamReadScope } from "./permissions";
import { getZonedDateTimeParts, isValidIanaTimeZone } from "./reminders-rules";
import { serializeTimeEntry } from "./time-entries";

/** Maksymalna liczba powtarzalnych parametrów `unitId` i `employeeId` w zapytaniach Core Directory. */
const CORE_DIRECTORY_BATCH_SIZE = 100;
const DEFAULT_TEAM_TIME_ZONE = "Europe/Warsaw";
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const UNKNOWN_EMPLOYEE = (employeeId: string): TeamEmployee => ({
  id: employeeId,
  firstName: "Nieznany",
  lastName: "pracownik",
});

function chunk<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size));
  }
  return result;
}

/**
 * Wylicza przedział dat kalendarzowych `[fromDate, toDate]` (`YYYY-MM-DD`, włącznie) do filtrowania
 * nieobecności zespołu na podstawie zapytania `from`/`to`:
 * - wartości `YYYY-MM-DD` traktowane są dosłownie,
 * - pełne znaczniki ISO (np. lokalna północ z przeglądarki w CET/CEST) przeliczane są w strefie czasu firmy.
 */
export function resolveAbsenceDateRange(
  query: TimeEntriesQuery,
  resolved: { readonly from: Date; readonly to: Date },
  now: Date = new Date(),
  timeZone: string = DEFAULT_TEAM_TIME_ZONE,
): { readonly fromDate: string; readonly toDate: string } {
  const today = getZonedDateTimeParts(now, timeZone).dateKey;
  const fromDate = query.from
    ? DATE_ONLY_REGEX.test(query.from)
      ? query.from
      : getZonedDateTimeParts(resolved.from, timeZone).dateKey
    : today;
  const toDate = query.to
    ? DATE_ONLY_REGEX.test(query.to)
      ? query.to
      : getZonedDateTimeParts(resolved.to, timeZone).dateKey
    : today;
  return fromDate <= toDate ? { fromDate, toDate } : { fromDate, toDate: fromDate };
}

/**
 * Zamienia zakres uprawnienia z migawki Core (`timotime.entries.read` albo `timotime.reports.reconciliation`)
 * na zakres bazy danych (`TeamScope`).
 *
 * - `ORGANIZATION`: wszyscy pracownicy firmy (`{ type: "ALL" }`).
 * - `LIMITED`: pracownicy przypisani do rozwiniętych jednostek `scope.unitIds` (odczyt przez Core Directory
 *   ze śledzeniem wszystkich stron `paginate`). Nadania typu `RESOURCE` (`scope.resourceIds`) są obecnie
 *   pomijane. Zwraca `null`, gdy w zakresie nie ma żadnych pracowników (bez zapytania do bazy).
 */
export async function resolveTeamDbScope(
  organizationId: string,
  accessScope: Exclude<AccessScope, { type: "NONE" }>,
): Promise<TeamScope | null> {
  if (accessScope.type === "ORGANIZATION") {
    return { type: "ALL" };
  }

  // Brak jednostek (np. samo nadanie RESOURCE poza zakresem tego etapu): nigdy nie pytaj o wszystkie jednostki firmy.
  if (accessScope.unitIds.length === 0) {
    return null;
  }

  const core = getMachineCoreClient();
  const employeeIds = new Set<string>();
  for (const unitBatch of chunk(accessScope.unitIds, CORE_DIRECTORY_BATCH_SIZE)) {
    for await (const member of paginate(core.listProductDirectoryUnitMembers, {
      path: { productKey: TIMOTIME_PERMISSIONS.product },
      query: { organizationId, unitId: unitBatch, limit: CORE_DIRECTORY_BATCH_SIZE },
    })) {
      employeeIds.add(member.employeeId);
    }
  }

  if (employeeIds.size === 0) {
    return null;
  }

  return { type: "EMPLOYEES", employeeIds: [...employeeIds] };
}

/**
 * Pracownicy firmy z Core Directory (`core:directory.read`): wskazani (zapytania po 100 identyfikatorów)
 * albo wszyscy (`null`), z kursorem przez wszystkie strony.
 */
export async function loadDirectoryEmployees(
  organizationId: string,
  employeeIds: readonly string[] | null,
): Promise<Map<string, DirectoryEmployee>> {
  const core = getMachineCoreClient();
  const batches = employeeIds === null ? [undefined] : chunk([...new Set(employeeIds)], CORE_DIRECTORY_BATCH_SIZE);
  const map = new Map<string, DirectoryEmployee>();
  for (const batch of batches) {
    for await (const employee of paginate(core.listProductDirectoryEmployees, {
      path: { productKey: TIMOTIME_PERMISSIONS.product },
      query: { organizationId, limit: CORE_DIRECTORY_BATCH_SIZE, ...(batch ? { employeeId: batch } : {}) },
    })) {
      map.set(employee.id, employee);
    }
  }
  return map;
}

export function toTeamEmployee(employee: DirectoryEmployee): TeamEmployee {
  return { id: employee.id, firstName: employee.firstName, lastName: employee.lastName };
}

/** Imiona i nazwiska wskazanych pracowników z Core Directory. */
export async function loadTeamEmployees(
  organizationId: string,
  employeeIds: readonly string[],
): Promise<Map<string, TeamEmployee>> {
  const employees = await loadDirectoryEmployees(organizationId, employeeIds);
  return new Map([...employees].map(([id, employee]) => [id, toTeamEmployee(employee)]));
}

/** Kolejność osób na listach: nazwisko, imię, identyfikator. */
export function compareTeamEmployees(a: TeamEmployee, b: TeamEmployee): number {
  return (
    a.lastName.localeCompare(b.lastName, "pl") ||
    a.firstName.localeCompare(b.firstName, "pl") ||
    a.id.localeCompare(b.id)
  );
}

function sortTeamAbsences(absences: TeamAbsence[]): TeamAbsence[] {
  return absences.sort((a, b) => {
    const byLast = a.employee.lastName.localeCompare(b.employee.lastName, "pl");
    if (byLast !== 0) return byLast;
    const byFirst = a.employee.firstName.localeCompare(b.employee.firstName, "pl");
    if (byFirst !== 0) return byFirst;
    const byStart = a.startDate.localeCompare(b.startDate);
    if (byStart !== 0) return byStart;
    return a.endDate.localeCompare(b.endDate);
  });
}

async function enrichTeamData(
  organizationId: string,
  entryRows: readonly TimeEntryRow[],
  absenceRows: readonly EmployeeAbsenceRow[],
): Promise<{ entries: TeamTimeEntry[]; absences: TeamAbsence[] }> {
  if (entryRows.length === 0 && absenceRows.length === 0) {
    return { entries: [], absences: [] };
  }

  const employeesById = await loadTeamEmployees(organizationId, [
    ...entryRows.map((row) => row.employeeId),
    ...absenceRows.map((row) => row.employeeId),
  ]);

  const entries: TeamTimeEntry[] = entryRows.map((row) => ({
    ...serializeTimeEntry(row),
    employee: employeesById.get(row.employeeId) ?? UNKNOWN_EMPLOYEE(row.employeeId),
  }));

  const absences: TeamAbsence[] = sortTeamAbsences(
    absenceRows.map((row) => ({
      id: row.resourceId,
      employeeId: row.employeeId,
      startDate: row.startDate,
      endDate: row.endDate,
      employee: employeesById.get(row.employeeId) ?? UNKNOWN_EMPLOYEE(row.employeeId),
    })),
  );

  return { entries, absences };
}

export interface TeamQueryOptions {
  readonly now?: Date;
  readonly timeZone?: string;
}

/**
 * Strefa czasowa firmy z katalogu Core. Przy awarii Core rzuca błąd: używaj tam, gdzie zła strefa zapisałaby złe dane
 * (granice zatwierdzanego miesiąca).
 */
export async function requireTeamTimeZone(organizationId: string): Promise<string> {
  const org = await getMachineCoreClient().getProductDirectoryOrganization({
    path: { productKey: TIMOTIME_PERMISSIONS.product },
    query: { organizationId },
  });
  return isValidIanaTimeZone(org.timeZone) ? org.timeZone : DEFAULT_TEAM_TIME_ZONE;
}

/**
 * Strefa czasowa firmy do widoków, żeby „dzisiaj” w widoku zespołu liczyć dla firmy, a nie dla serwera.
 * Przy awarii Core albo niepoprawnej strefie widok działa dalej ze strefą domyślną.
 */
export async function resolveTeamTimeZone(organizationId: string, override?: string): Promise<string> {
  if (override) return override;
  try {
    return await requireTeamTimeZone(organizationId);
  } catch {
    return DEFAULT_TEAM_TIME_ZONE;
  }
}

/**
 * Otwarte wpisy czasu pracy oraz dzisiejsze zatwierdzone nieobecności osób w zakresie
 * uprawnienia `timotime.entries.read`.
 */
export async function getTeamCurrentEntries(caller: Caller, options: TeamQueryOptions = {}): Promise<TeamCurrentList> {
  const accessScope = await assertTeamReadScope(caller);
  const dbScope = await resolveTeamDbScope(caller.organizationId, accessScope);
  if (!dbScope) {
    return { entries: [], absences: [] };
  }

  const timeZone = await resolveTeamTimeZone(caller.organizationId, options.timeZone);
  const today = getZonedDateTimeParts(options.now ?? new Date(), timeZone).dateKey;

  const { entryRows, absenceRows } = await withTeamScope(getDb(), caller, dbScope, async (tx) => {
    const employeeFilter = dbScope.type === "EMPLOYEES" ? { employeeId: { in: [...dbScope.employeeIds] } } : {};
    const entries = await tx.timeEntry.findMany({
      where: {
        endedAt: null,
        ...employeeFilter,
      },
      orderBy: { startedAt: "desc" },
    });
    const absences = await tx.employeeAbsence.findMany({
      where: {
        ...employeeFilter,
        startDate: { lte: today },
        endDate: { gte: today },
      },
      orderBy: [{ startDate: "asc" }, { endDate: "asc" }, { resourceId: "asc" }],
    });
    return { entryRows: entries, absenceRows: absences };
  });

  return enrichTeamData(caller.organizationId, entryRows, absenceRows);
}

/**
 * Wpisy czasu pracy oraz zatwierdzone nieobecności zespołu nakładające się na przedział `[from, to]`
 * (domyślnie dzisiaj, maks. 31 dni) dla pracowników w zakresie uprawnienia `timotime.entries.read`.
 */
export async function listTeamTimeEntries(
  caller: Caller,
  query: TimeEntriesQuery,
  options: TeamQueryOptions = {},
): Promise<TeamTimeEntriesList> {
  const accessScope = await assertTeamReadScope(caller);
  const now = options.now ?? new Date();
  const { from, to } = resolveEntriesRange(query, now);
  const dbScope = await resolveTeamDbScope(caller.organizationId, accessScope);
  if (!dbScope) {
    return {
      entries: [],
      absences: [],
      from: from.toISOString(),
      to: to.toISOString(),
    };
  }

  const { fromDate, toDate } = resolveAbsenceDateRange(
    query,
    { from, to },
    now,
    await resolveTeamTimeZone(caller.organizationId, options.timeZone),
  );

  const { entryRows, absenceRows } = await withTeamScope(getDb(), caller, dbScope, async (tx) => {
    const employeeFilter = dbScope.type === "EMPLOYEES" ? { employeeId: { in: [...dbScope.employeeIds] } } : {};
    const entries = await tx.timeEntry.findMany({
      where: {
        ...employeeFilter,
        startedAt: { lte: to },
        OR: [{ endedAt: null }, { endedAt: { gte: from } }],
      },
      orderBy: { startedAt: "desc" },
    });
    const absences = await tx.employeeAbsence.findMany({
      where: {
        ...employeeFilter,
        startDate: { lte: toDate },
        endDate: { gte: fromDate },
      },
      orderBy: [{ startDate: "asc" }, { endDate: "asc" }, { resourceId: "asc" }],
    });
    return { entryRows: entries, absenceRows: absences };
  });

  const enriched = await enrichTeamData(caller.organizationId, entryRows, absenceRows);

  return {
    entries: enriched.entries,
    absences: enriched.absences,
    from: from.toISOString(),
    to: to.toISOString(),
  };
}
