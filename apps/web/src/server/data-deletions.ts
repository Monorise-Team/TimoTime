import "server-only";
import { createDataDeletions, type DataDeletionJob, type DataDeletions } from "@monorise-team/sdk";
import { TIMOTIME_PERMISSIONS } from "@timotime/contracts";
import { isCompanyRemoved, markCompanyRemoved, withCompanyRemoval, type PrismaClient, type Tx } from "@timotime/db";
import { config } from "./config";
import { getDataRequestsCoreClient } from "./core";
import { getDb } from "./db";

/**
 * Usunięcie danych firmy po końcu umowy (K-26, ADR-0120). Core zleca je 30 dni po zakończeniu umowy, a bez
 * potwierdzenia TimoTime nie usunie firmy u siebie. Nową tabelę dopisz tutaj albo do `KEPT_MODELS`; pilnuje tego test.
 */

/** Tabele z danymi firmy w kolejności usuwania. */
const DELETE_BY_MODEL = {
  Session: (tx, where) => tx.session.deleteMany({ where }),
  OutboxEvent: (tx, where) => tx.outboxEvent.deleteMany({ where }),
  ReportEmailSubscription: (tx, where) => tx.reportEmailSubscription.deleteMany({ where }),
  TaskTimeDailyTotal: (tx, where) => tx.taskTimeDailyTotal.deleteMany({ where }),
  EmployeeAbsence: (tx, where) => tx.employeeAbsence.deleteMany({ where }),
  TimeCorrection: (tx, where) => tx.timeCorrection.deleteMany({ where }),
  Timesheet: (tx, where) => tx.timesheet.deleteMany({ where }),
  TimeEntry: (tx, where) => tx.timeEntry.deleteMany({ where }),
  PersonRemoval: (tx, where) => tx.personRemoval.deleteMany({ where }),
} satisfies Record<string, (tx: Tx, where: { organizationId: string }) => Promise<unknown>>;

export const DELETED_MODELS = Object.keys(DELETE_BY_MODEL);

/** Tabele, które zostają, z powodem. */
export const KEPT_MODELS: Readonly<Record<string, string>> = {
  CompanyRemoval: "znacznik usuniętej firmy, który zatrzymuje spóźnione zdarzenia",
  EventFeedCursor: "miejsce w kanale zdarzeń wspólne dla wszystkich firm",
  ProcessedEvent: "losowe identyfikatory zdarzeń bez firmy i osoby",
  EventResourceVersion: "losowe identyfikatory nieobecności bez firmy i osoby",
};

/**
 * Usuwa wszystkie dane jednej firmy. Każda tabela ma osobną transakcję, więc przerwana próba niczego nie cofa,
 * a następna usuwa resztę. Brak danych to sukces.
 */
export async function deleteCompanyData(
  db: PrismaClient,
  { organizationId, requestId }: Pick<DataDeletionJob, "organizationId" | "requestId">,
  signal?: AbortSignal,
): Promise<void> {
  // Od tej chwili odbiorca zdarzeń nic już nie zapisze dla tej firmy
  await markCompanyRemoved(db, { organizationId, requestId });
  for (const deleteRows of Object.values(DELETE_BY_MODEL)) {
    signal?.throwIfAborted();
    await withCompanyRemoval(db, organizationId, (tx) => deleteRows(tx, { organizationId }));
  }
}

/**
 * Pomija zdarzenia firm, których dane usunięto. Blokada w `isCompanyRemoved` sprawia, że zdarzenie zapisuje się
 * w całości przed usunięciem albo wcale.
 */
export async function shouldSkipCompany(
  tx: { readonly $executeRaw?: Tx["$executeRaw"] | undefined; readonly $queryRaw?: Tx["$queryRaw"] | undefined },
  organizationId: string | null,
): Promise<boolean> {
  if (organizationId === null || !tx.$executeRaw || !tx.$queryRaw) return false; // bez firmy albo atrapa bazy w testach
  return isCompanyRemoved({ $executeRaw: tx.$executeRaw.bind(tx), $queryRaw: tx.$queryRaw.bind(tx) }, organizationId);
}

export function createTimoTimeDataDeletions(): DataDeletions {
  return createDataDeletions({
    core: getDataRequestsCoreClient(),
    productKey: TIMOTIME_PERMISSIONS.product,
    deleteCompany: (job, signal) => deleteCompanyData(getDb(), job, signal),
    intervalMs: config.dataDeletionsIntervalMs,
    onError: (error, job) => {
      console.warn(
        `[timotime.data-deletions] Zlecenie ${job?.requestId ?? "(odbiór z Core)"} wróci później:`,
        error instanceof Error ? error.message : error,
      );
    },
  });
}

// Jedna pętla na proces, także przy osobnych kopiach modułów w Next.js i przeładowaniu w development.
const processGlobal = globalThis as typeof globalThis & { __timotimeDataDeletions?: DataDeletions };

/** Usuwa dane firm na zlecenie Core, gdy `config.dataDeletionsIntervalMs > 0`. */
export function startDataDeletions(): void {
  if (processGlobal.__timotimeDataDeletions || config.dataDeletionsIntervalMs <= 0) return;
  processGlobal.__timotimeDataDeletions = createTimoTimeDataDeletions();
  processGlobal.__timotimeDataDeletions.start();
}

/** Sprawdza zlecenia od razu, po zdarzeniu `organization.data_deletion.requested`. */
export function wakeDataDeletions(): void {
  processGlobal.__timotimeDataDeletions?.wake();
}
