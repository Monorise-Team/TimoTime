import "server-only";
import { createPersonRemovals, type PersonRemoval, type PersonRemovals } from "@monorise-team/sdk";
import { TIMOTIME_PERMISSIONS } from "@timotime/contracts";
import { applyPersonRemovalScope, lockEmployeeTime, type PrismaClient, type Tx } from "@timotime/db";
import { config } from "./config";
import { getDataRequestsCoreClient } from "./core";
import { getDb } from "./db";

/**
 * Usunięcie danych osoby (K-26, ADR-0120). Core zastępuje imię i nazwisko wpisem „Usunięta osoba #1”, a TimoTime usuwa
 * teksty i dane bez obowiązku przechowywania. Ewidencja czasu pracy zostaje na 10 lat, potem znika sama.
 */

/** Ewidencję przechowuje się jak akta: do końca dziesiątego roku po roku ostatniego zapisu. */
const RETENTION_YEARS = 10;
const REMOVED_TEXT = "Treść usunięta";

type RawTx = Pick<Tx, "$executeRaw" | "$queryRaw">;

export interface RemovedPerson {
  readonly requestId: string;
  readonly organizationId: string;
  readonly employeeId: string;
  /** Dawne konto osoby; `null`, gdy go nie miała. */
  readonly accountId: string | null;
}

/** Czy dane tej osoby już usunięto. Spóźnione zdarzenie z innej aplikacji nie może ich przywrócić. */
export async function isPersonRemoved(
  tx: { readonly $queryRaw?: Tx["$queryRaw"] | undefined },
  organizationId: string,
  employeeId: string,
): Promise<boolean> {
  if (!tx.$queryRaw) return false; // atrapa bazy w testach bez PostgreSQL
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM "public"."person_removals"
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid`;
  return rows.length > 0;
}

/** Rok ostatniego zapisu w ewidencji osoby albo `null`, gdy nie ma żadnego wpisu ani miesiąca (same nieobecności to kopia z HiraHR). */
async function lastRecordedYear(tx: RawTx, organizationId: string, employeeId: string): Promise<number | null> {
  const [row] = await tx.$queryRaw<{ recorded: number | null; absent: number | null }[]>`
    SELECT GREATEST(
             (SELECT max(extract(year FROM "ended_at" AT TIME ZONE 'Europe/Warsaw')) FROM "public"."time_entries"
               WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid),
             (SELECT max(left("month", 4)::int) FROM "public"."timesheets"
               WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid)
           )::int AS "recorded",
           (SELECT max(left("end_date", 4)::int) FROM "public"."employee_absences"
             WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid) AS "absent"`;
  if (!row || row.recorded === null) return null;
  return Math.max(row.recorded, row.absent ?? 0);
}

/** Usuwa całą ewidencję osoby. Baza pozwala na to tylko, gdy zlecenie nie ma terminu przechowywania. */
async function deleteRecords(tx: RawTx, organizationId: string, employeeId: string): Promise<void> {
  await tx.$executeRaw`DELETE FROM "public"."time_corrections"
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid`;
  await tx.$executeRaw`DELETE FROM "public"."timesheets"
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid`;
  await tx.$executeRaw`DELETE FROM "public"."time_entries"
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid`;
  await tx.$executeRaw`DELETE FROM "public"."employee_absences"
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid`;
}

/** Usuwa teksty z ewidencji, która zostaje: godziny są potrzebne z mocy prawa, notatki nie. */
async function clearRecordTexts(tx: RawTx, organizationId: string, employeeId: string): Promise<void> {
  await tx.$executeRaw`UPDATE "public"."time_entries" SET "note" = NULL
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid AND "note" IS NOT NULL`;
  await tx.$executeRaw`UPDATE "public"."time_corrections"
    SET "note" = NULL, "reason" = ${REMOVED_TEXT}, "decision_note" = NULL
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid`;
  await tx.$executeRaw`UPDATE "public"."timesheets" SET "reopen_reason" = ${REMOVED_TEXT}
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid
      AND "reopen_reason" IS NOT NULL`;
}

/**
 * Usuwa dane osoby w transakcji odbioru zdarzenia i zapisuje zlecenie. Core dowie się o wyniku z pętli w tle
 * (`startPersonRemovals`). Powtórzone zlecenie nic nie zmienia.
 */
export async function removePersonInTx(tx: RawTx, person: RemovedPerson, now: Date = new Date()): Promise<void> {
  const { requestId, organizationId, employeeId, accountId } = person;
  const added = await tx.$executeRaw`
    INSERT INTO "public"."person_removals" ("request_id", "organization_id", "employee_id")
    VALUES (${requestId}::uuid, ${organizationId}::uuid, ${employeeId}::uuid)
    ON CONFLICT DO NOTHING`;
  if (added === 0) return;

  if (accountId !== null) {
    await tx.$executeRaw`DELETE FROM "auth"."sessions" WHERE "account_id" = ${accountId}::uuid`;
    // Ustawienie e-maila z raportem widzi i usuwa tylko jego właściciel (RLS)
    await tx.$executeRaw`SELECT set_config('app.organization_id', ${organizationId}, true),
                                set_config('app.account_id', ${accountId}, true)`;
    await tx.$executeRaw`DELETE FROM "public"."report_email_subscriptions"
      WHERE "organization_id" = ${organizationId}::uuid AND "account_id" = ${accountId}::uuid`;
  }

  await applyPersonRemovalScope(tx, organizationId, employeeId);
  await lockEmployeeTime(tx, organizationId, employeeId);
  await tx.$executeRaw`DELETE FROM "public"."task_time_daily_totals"
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid`;
  // Niezakończony wpis nie jest ewidencją, a bez osoby nikt go już nie zakończy
  await tx.$executeRaw`DELETE FROM "public"."time_entries"
    WHERE "organization_id" = ${organizationId}::uuid AND "employee_id" = ${employeeId}::uuid AND "ended_at" IS NULL`;

  const year = await lastRecordedYear(tx, organizationId, employeeId);
  const retainedUntil = year === null ? null : `${year + RETENTION_YEARS}-12-31`;
  if (retainedUntil === null || retainedUntil < now.toISOString().slice(0, 10)) {
    await deleteRecords(tx, organizationId, employeeId);
    return;
  }
  await clearRecordTexts(tx, organizationId, employeeId);
  await tx.$executeRaw`UPDATE "public"."person_removals" SET "retained_until" = ${retainedUntil}::date
    WHERE "request_id" = ${requestId}::uuid`;
}

/** Zlecenia usunięcia danych w bazie TimoTime dla `createPersonRemovals`. */
export function createPersonRemovalStore(db: PrismaClient) {
  const list = async (where: NonNullable<Parameters<PrismaClient["personRemoval"]["findMany"]>[0]>["where"]) => {
    const rows = await db.personRemoval.findMany({ where, orderBy: { requestId: "asc" } });
    return rows.map(({ requestId, organizationId, employeeId, retainedUntil }): PersonRemoval => ({
      requestId,
      organizationId,
      employeeId,
      retention: retainedUntil && {
        reason: "WORKING_TIME_RECORDS",
        until: retainedUntil.toISOString().slice(0, 10),
      },
    }));
  };
  return {
    listExpired: (today: string) => list({ retainedUntil: { lt: new Date(today) } }),
    listUnconfirmed: () => list({ confirmedAt: null }),
    purge: ({ requestId, organizationId, employeeId }: PersonRemoval) =>
      db.$transaction(async (tx) => {
        await tx.personRemoval.update({ where: { requestId }, data: { retainedUntil: null, confirmedAt: null } });
        await applyPersonRemovalScope(tx, organizationId, employeeId);
        await deleteRecords(tx, organizationId, employeeId);
      }),
    markConfirmed: async ({ requestId, retention }: PersonRemoval) => {
      await db.personRemoval.updateMany({
        where: { requestId, retainedUntil: retention && new Date(retention.until) },
        data: { confirmedAt: new Date() },
      });
    },
  };
}

export function createTimoTimePersonRemovals(options: { now?: () => number; db?: PrismaClient } = {}): PersonRemovals {
  return createPersonRemovals({
    core: { completeProductDataRequest: (request) => getDataRequestsCoreClient().completeProductDataRequest(request) },
    productKey: TIMOTIME_PERMISSIONS.product,
    store: createPersonRemovalStore(options.db ?? getDb()),
    intervalMs: config.personRemovalsIntervalMs,
    ...(options.now ? { now: options.now } : {}),
    onError: (error, removal) => {
      console.warn(
        `[timotime.person-removals] Zlecenie ${removal?.requestId ?? "(odczyt z bazy)"} wróci później:`,
        error instanceof Error ? error.message : error,
      );
    },
  });
}

// Jedna pętla na proces, także przy osobnych kopiach modułów w Next.js i przeładowaniu w development.
const processGlobal = globalThis as typeof globalThis & { __timotimeStopPersonRemovals?: (() => void) | null };

/** Potwierdza zlecenia w Core i usuwa ewidencję po terminie, gdy `config.personRemovalsIntervalMs > 0`. */
export function startPersonRemovals(): void {
  if (processGlobal.__timotimeStopPersonRemovals || config.personRemovalsIntervalMs <= 0) return;
  processGlobal.__timotimeStopPersonRemovals = createTimoTimePersonRemovals().start();
}
