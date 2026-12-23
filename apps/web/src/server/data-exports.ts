import "server-only";
import { CoreApiError, paginate, type CoreClient } from "@monorise-team/sdk";
import {
  createDataExports,
  type DataExportJob,
  type DataExports,
  type ExportColumn,
  type ExportWriter,
} from "@monorise-team/sdk/exports";
import { TIME_ENTRY_KIND_LABELS, TIMOTIME_PERMISSIONS, TimesheetDay, TimesheetTotals } from "@timotime/contracts";
import {
  withCompanyExport,
  type PrismaClient,
  type TimeCorrectionModel,
  type TimeEntryModel,
  type TimesheetModel,
  type Tx,
} from "@timotime/db";
import { CORRECTION_ACTION_LABELS, CORRECTION_STATUS_LABELS, TIMESHEET_STATE_LABELS } from "@/app/app/month-helpers";
import { config } from "./config";
import { getDataRequestsCoreClient, getMachineCoreClient } from "./core";
import { getDb } from "./db";

/**
 * Część TimoTime w eksporcie danych firmy (K-26, ADR-0120): czas pracy, poprawki i miesiące wszystkich osób.
 * Nową tabelę w bazie dopisz tutaj albo do `NOT_EXPORTED_MODELS`; pilnuje tego test.
 */

export const EXPORTED_MODELS = ["TimeEntry", "TimeCorrection", "Timesheet"] as const;

/** Tabele, których celowo nie ma w eksporcie, z powodem. */
export const NOT_EXPORTED_MODELS: Readonly<Record<string, string>> = {
  Session: "sesje i zaszyfrowane tokeny",
  EventFeedCursor: "stan techniczny odbioru zdarzeń",
  ProcessedEvent: "stan techniczny odbioru zdarzeń",
  EventResourceVersion: "stan techniczny odbioru zdarzeń",
  OutboxEvent: "kolejka techniczna",
  ReportEmailSubscription: "osobiste ustawienie e-maila, nie dane firmy",
  EmployeeAbsence: "kopia z HiraHR, który eksportuje oryginał",
  TaskTimeDailyTotal: "kopia z KivoTasks, który eksportuje oryginał",
  PersonRemoval: "stan zleceń, które eksportuje Core",
  CompanyRemoval: "znacznik firmy, której dane już usunięto",
};

export interface CollectOptions {
  readonly db: PrismaClient;
  readonly core: Pick<CoreClient, "listProductDirectoryEmployees">;
  readonly pageSize?: number;
}

const DEFAULT_PAGE_SIZE = 500;

interface People {
  readonly byEmployee: ReadonlyMap<string, string>;
  readonly byAccount: ReadonlyMap<string, string>;
}

/**
 * Imiona i nazwiska z Core. Gdy dostęp firmy do TimoTime już się skończył, Core ich nie poda, więc zostają same
 * identyfikatory, które łączą się z plikami `pracownicy` i `konta` z części Core.
 */
async function loadPeople(core: CollectOptions["core"], organizationId: string, signal: AbortSignal): Promise<People> {
  const byEmployee = new Map<string, string>();
  const byAccount = new Map<string, string>();
  try {
    for await (const person of paginate(core.listProductDirectoryEmployees, {
      path: { productKey: TIMOTIME_PERMISSIONS.product },
      query: { organizationId, limit: 100 },
      signal,
    })) {
      const name = `${person.firstName} ${person.lastName}`.trim();
      byEmployee.set(person.id, name);
      if (person.accountId) byAccount.set(person.accountId, name);
    }
  } catch (error) {
    if (!(error instanceof CoreApiError) || (error.status !== 403 && error.status !== 404)) throw error;
  }
  return { byEmployee, byAccount };
}

/** Wiersze stronami, każda w krótkiej transakcji, żeby duża firma nie zajęła pamięci ani połączenia z bazą. */
async function* readPages<T>(
  read: (tx: Tx, after: T | undefined, take: number) => Promise<T[]>,
  { db, organizationId, pageSize, signal }: ReadOptions,
): AsyncGenerator<T> {
  let after: T | undefined;
  do {
    signal.throwIfAborted();
    const page = await withCompanyExport(db, organizationId, (tx) => read(tx, after, pageSize));
    yield* page;
    after = page.length === pageSize ? page.at(-1) : undefined;
  } while (after);
}

interface ReadOptions {
  readonly db: PrismaClient;
  readonly organizationId: string;
  readonly pageSize: number;
  readonly signal: AbortSignal;
}

const minutesBetween = (from: Date, to: Date | null) =>
  to ? Math.round((to.getTime() - from.getTime()) / 60_000) : null;

/** Zapisuje wszystkie dane jednej firmy do archiwum eksportu. */
export async function collectCompanyData(
  writer: ExportWriter,
  job: DataExportJob,
  signal: AbortSignal,
  { db, core, pageSize = DEFAULT_PAGE_SIZE }: CollectOptions,
): Promise<void> {
  const { organizationId } = job;
  const options: ReadOptions = { db, organizationId, pageSize, signal };
  const people = await loadPeople(core, organizationId, signal);

  const personColumns: readonly ExportColumn<{ employeeId: string }>[] = [
    { key: "employee", label: "Osoba", value: (row) => people.byEmployee.get(row.employeeId) },
    { key: "employeeId", label: "Identyfikator osoby", value: (row) => row.employeeId },
  ];
  const accountName = (accountId: string | null) => accountId && people.byAccount.get(accountId);

  await writer.addTable<TimeEntryModel>({
    name: "czas-pracy",
    description: "Wpisy czasu pracy wszystkich osób, także przerwy",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      ...personColumns,
      { key: "kind", label: "Rodzaj", value: (row) => TIME_ENTRY_KIND_LABELS[row.kind] },
      { key: "startedAt", label: "Początek", value: (row) => row.startedAt },
      { key: "endedAt", label: "Koniec", value: (row) => row.endedAt },
      { key: "minutes", label: "Minuty", value: (row) => minutesBetween(row.startedAt, row.endedAt) },
      { key: "note", label: "Notatka", value: (row) => row.note },
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(
      (tx, after, take) =>
        tx.timeEntry.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          orderBy: { id: "asc" },
          take,
        }),
      options,
    ),
  });

  await writer.addTable<TimeCorrectionModel>({
    name: "poprawki-czasu",
    description: "Zgłoszone poprawki czasu pracy z decyzją",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      ...personColumns,
      { key: "action", label: "Rodzaj poprawki", value: (row) => CORRECTION_ACTION_LABELS[row.action] },
      { key: "entryId", label: "Identyfikator wpisu", value: (row) => row.entryId },
      {
        key: "originalKind",
        label: "Rodzaj przed zmianą",
        value: (row) => row.originalKind && TIME_ENTRY_KIND_LABELS[row.originalKind],
      },
      { key: "originalStartedAt", label: "Początek przed zmianą", value: (row) => row.originalStartedAt },
      { key: "originalEndedAt", label: "Koniec przed zmianą", value: (row) => row.originalEndedAt },
      { key: "kind", label: "Rodzaj po zmianie", value: (row) => row.kind && TIME_ENTRY_KIND_LABELS[row.kind] },
      { key: "startedAt", label: "Początek po zmianie", value: (row) => row.startedAt },
      { key: "endedAt", label: "Koniec po zmianie", value: (row) => row.endedAt },
      { key: "note", label: "Notatka", value: (row) => row.note },
      { key: "reason", label: "Powód", value: (row) => row.reason },
      { key: "status", label: "Decyzja", value: (row) => CORRECTION_STATUS_LABELS[row.status] },
      { key: "decidedBy", label: "Kto zdecydował", value: (row) => accountName(row.decidedByAccountId) },
      {
        key: "decidedByAccountId",
        label: "Identyfikator konta osoby, która zdecydowała",
        value: (row) => row.decidedByAccountId,
      },
      { key: "decidedAt", label: "Data decyzji", value: (row) => row.decidedAt },
      { key: "decisionNote", label: "Uwaga do decyzji", value: (row) => row.decisionNote },
      { key: "createdAt", label: "Data zgłoszenia", value: (row) => row.createdAt },
    ],
    rows: readPages(
      (tx, after, take) =>
        tx.timeCorrection.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          orderBy: { id: "asc" },
          take,
        }),
      options,
    ),
  });

  const readTimesheets = () =>
    readPages<TimesheetModel>(
      (tx, after, take) =>
        tx.timesheet.findMany({
          where: {
            organizationId,
            ...(after && {
              OR: [
                { employeeId: { gt: after.employeeId } },
                { employeeId: after.employeeId, month: { gt: after.month } },
              ],
            }),
          },
          orderBy: [{ employeeId: "asc" }, { month: "asc" }],
          take,
        }),
      options,
    );

  await writer.addTable<{ row: TimesheetModel; totals: TimesheetTotals | undefined }>({
    name: "miesiace",
    description: "Zatwierdzone miesiące czasu pracy z sumami",
    columns: [
      { key: "month", label: "Miesiąc", value: ({ row }) => row.month },
      { key: "employee", label: "Osoba", value: ({ row }) => people.byEmployee.get(row.employeeId) },
      { key: "employeeId", label: "Identyfikator osoby", value: ({ row }) => row.employeeId },
      { key: "status", label: "Stan", value: ({ row }) => TIMESHEET_STATE_LABELS[row.status] },
      { key: "revision", label: "Numer zatwierdzenia", value: ({ row }) => row.revision },
      { key: "workMinutes", label: "Praca (minuty)", value: ({ totals }) => totals?.workMinutes },
      { key: "normMinutes", label: "Norma (minuty)", value: ({ totals }) => totals?.normMinutes },
      { key: "overtimeMinutes", label: "Nadgodziny (minuty)", value: ({ totals }) => totals?.overtimeMinutes },
      { key: "nightMinutes", label: "Praca w nocy (minuty)", value: ({ totals }) => totals?.nightMinutes },
      {
        key: "dayOffWorkMinutes",
        label: "Praca w dni wolne (minuty)",
        value: ({ totals }) => totals?.dayOffWorkMinutes,
      },
      { key: "absentDays", label: "Dni nieobecności", value: ({ totals }) => totals?.absentDays },
      { key: "timeZone", label: "Strefa czasowa", value: ({ row }) => row.timeZone },
      { key: "approvedBy", label: "Kto zatwierdził", value: ({ row }) => accountName(row.approvedByAccountId) },
      {
        key: "approvedByAccountId",
        label: "Identyfikator konta osoby, która zatwierdziła",
        value: ({ row }) => row.approvedByAccountId,
      },
      { key: "approvedAt", label: "Data zatwierdzenia", value: ({ row }) => row.approvedAt },
      {
        key: "reopenedBy",
        label: "Kto otworzył ponownie",
        value: ({ row }) => accountName(row.reopenedByAccountId),
      },
      {
        key: "reopenedByAccountId",
        label: "Identyfikator konta osoby, która otworzyła ponownie",
        value: ({ row }) => row.reopenedByAccountId,
      },
      { key: "reopenedAt", label: "Data ponownego otwarcia", value: ({ row }) => row.reopenedAt },
      { key: "reopenReason", label: "Powód ponownego otwarcia", value: ({ row }) => row.reopenReason },
    ],
    rows: mapRows(readTimesheets(), (row) => [{ row, totals: TimesheetTotals.safeParse(row.totals).data }]),
  });

  await writer.addTable<{ employeeId: string; day: TimesheetDay }>({
    name: "dni-miesiecy",
    description: "Dni z zatwierdzonych miesięcy, dokładnie takie jak w chwili zatwierdzenia",
    columns: [
      { key: "date", label: "Dzień", value: ({ day }) => day.date },
      { key: "employee", label: "Osoba", value: ({ employeeId }) => people.byEmployee.get(employeeId) },
      { key: "employeeId", label: "Identyfikator osoby", value: ({ employeeId }) => employeeId },
      { key: "workMinutes", label: "Praca (minuty)", value: ({ day }) => day.workMinutes },
      { key: "normMinutes", label: "Norma (minuty)", value: ({ day }) => day.normMinutes },
      { key: "overtimeMinutes", label: "Nadgodziny (minuty)", value: ({ day }) => day.overtimeMinutes },
      { key: "nightMinutes", label: "Praca w nocy (minuty)", value: ({ day }) => day.nightMinutes },
      { key: "dayOff", label: "Dzień wolny", value: ({ day }) => day.dayOff },
      { key: "absent", label: "Nieobecność", value: ({ day }) => day.absent },
    ],
    rows: mapRows(readTimesheets(), ({ employeeId, days }) =>
      TimesheetDay.array()
        .parse(days)
        .map((day) => ({ employeeId, day })),
    ),
  });
}

async function* mapRows<T, U>(rows: AsyncIterable<T>, map: (row: T) => readonly U[]): AsyncGenerator<U> {
  for await (const row of rows) yield* map(row);
}

export function createTimoTimeDataExports(): DataExports {
  return createDataExports({
    core: getDataRequestsCoreClient(),
    productKey: TIMOTIME_PERMISSIONS.product,
    title: "TimoTime",
    collect: (writer, job, signal) =>
      collectCompanyData(writer, job, signal, { db: getDb(), core: getMachineCoreClient() }),
    intervalMs: config.dataExportsIntervalMs,
    onError: (error, job) => {
      console.warn(
        `[timotime.data-exports] Eksport ${job?.exportId ?? "(odbiór z Core)"} wróci później:`,
        error instanceof Error ? error.message : error,
      );
    },
  });
}

// Jedna pętla na proces, także przy osobnych kopiach modułów w Next.js i przeładowaniu w development.
const processGlobal = globalThis as typeof globalThis & { __timotimeDataExports?: DataExports };

/** Przygotowuje części eksportu zlecone przez Core, gdy `config.dataExportsIntervalMs > 0`. */
export function startDataExports(): void {
  if (processGlobal.__timotimeDataExports || config.dataExportsIntervalMs <= 0) return;
  processGlobal.__timotimeDataExports = createTimoTimeDataExports();
  processGlobal.__timotimeDataExports.start();
}

/** Sprawdza zlecenia od razu, po zdarzeniu `organization.data_export.requested`. */
export function wakeDataExports(): void {
  processGlobal.__timotimeDataExports?.wake();
}
