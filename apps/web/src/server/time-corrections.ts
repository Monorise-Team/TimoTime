import "server-only";
import {
  CORRECTION_LOOKBACK_MONTHS,
  TIMOTIME_PERMISSIONS,
  type CreateTimeCorrectionInput,
  type DecideTimeCorrectionInput,
  type TimeCorrection,
} from "@timotime/contracts";
import {
  lockEmployeeTime,
  Prisma,
  uuidv7,
  withCorrectionDecision,
  withTeamScope,
  withUser,
  type TimeCorrectionModel as TimeCorrectionRow,
  type Tx,
} from "@timotime/db";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { getDb } from "./db";
import { assertTimePermission } from "./permissions";
import { getZonedDateTimeParts } from "./reminders-rules";
import { requireTeamTimeZone } from "./team-entries";
import { monthOfDate, rangesOverlap, shiftMonthKey, timesheetPeriod } from "./timesheet-rules";
import { assertCanDecideFor, requireApprovalScope, serializeCorrection } from "./timesheets";

/**
 * Poprawki wpisów (ADR-0122): osoba zgłasza dodanie, zmianę albo usunięcie zakończonego wpisu, a osoba
 * z `timotime.entries.approve` w zakresie je przyjmuje albo odrzuca.
 */

const OVERLAP_MESSAGE = "W tym czasie jest już inny wpis";
const CORRECTION_NOT_FOUND_MESSAGE = "Nie ma takiej poprawki";

export interface CorrectionOptions {
  readonly now?: Date;
}

const conflict = (message: string) => new ApiFailure(409, "CONFLICT", message);
const invalid = (field: string, message: string) =>
  new ApiFailure(422, "VALIDATION_FAILED", message, [{ field, message }]);

/** Wyzwalacz bazy odrzucił zapis, bo wpis albo poprawka dotyczy zatwierdzonego miesiąca. */
function isTimesheetClosed(error: unknown): boolean {
  return error instanceof Error && (error.message.includes("TIMESHEET_CLOSED") || isTimesheetClosed(error.cause));
}

async function mapWriteErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isTimesheetClosed(error)) {
      throw conflict("Ten miesiąc jest zatwierdzony. Najpierw trzeba go ponownie otworzyć.");
    }
    throw error;
  }
}

/** Wpisy osoby, które mają wspólny czas z podanym przedziałem. */
function overlappingEntries(employeeId: string, range: { startedAt: Date; endedAt: Date }, exceptIds: string[]) {
  return {
    employeeId,
    id: { notIn: exceptIds },
    startedAt: { lt: range.endedAt },
    OR: [{ endedAt: null }, { endedAt: { gt: range.startedAt } }],
  } satisfies Prisma.TimeEntryWhereInput;
}

/** Najwcześniejsza chwila, której może dotyczyć poprawka: pierwszy dzień miesiąca sprzed 12 miesięcy w strefie firmy. */
async function earliestCorrectionStart(organizationId: string, now: Date): Promise<Date> {
  const timeZone = await requireTeamTimeZone(organizationId);
  const month = monthOfDate(getZonedDateTimeParts(now, timeZone).dateKey);
  return timesheetPeriod(shiftMonthKey(month, -CORRECTION_LOOKBACK_MONTHS), timeZone)!.start;
}

async function requireFinishedEntry(tx: Tx, accountId: string, entryId: string) {
  const entry = await tx.timeEntry.findFirst({ where: { id: entryId, accountId } });
  if (!entry) throw new ApiFailure(404, "NOT_FOUND", "Nie ma takiego wpisu");
  if (!entry.endedAt) throw conflict("Najpierw zakończ ten wpis");
  return { ...entry, endedAt: entry.endedAt };
}

/** Zgłoszenie poprawki własnego wpisu (`POST /api/v1/time/corrections`). */
export async function createTimeCorrection(
  caller: Caller,
  input: CreateTimeCorrectionInput,
  options: CorrectionOptions = {},
): Promise<TimeCorrection> {
  await assertTimePermission(caller, TIMOTIME_PERMISSIONS.keys["entries.write_own"]);
  const now = options.now ?? new Date();
  const earliest = await earliestCorrectionStart(caller.organizationId, now);
  const assertNotTooOld = (startedAt: Date) => {
    if (startedAt < earliest) {
      throw invalid("startedAt", `Poprawkę można zgłosić najwyżej ${CORRECTION_LOOKBACK_MONTHS} miesięcy wstecz`);
    }
  };

  try {
    return await mapWriteErrors(() =>
      withUser(getDb(), caller, async (tx) => {
        const original =
          input.action === "ADD" ? null : await requireFinishedEntry(tx, caller.accountId, input.entryId);
        if (original) assertNotTooOld(original.startedAt);
        const entryId = original?.id ?? uuidv7(now.getTime());
        const proposed =
          input.action === "REMOVE"
            ? null
            : {
                kind: input.kind,
                startedAt: new Date(input.startedAt),
                endedAt: new Date(input.endedAt),
                note: (input.note === undefined ? original?.note : input.note) || null,
              };

        if (proposed) {
          assertNotTooOld(proposed.startedAt);
          if (proposed.endedAt > now) throw invalid("endedAt", "Wpis nie może kończyć się w przyszłości");
          if (
            original &&
            original.kind === proposed.kind &&
            original.startedAt.getTime() === proposed.startedAt.getTime() &&
            original.endedAt.getTime() === proposed.endedAt.getTime() &&
            (original.note ?? null) === proposed.note
          ) {
            throw invalid("startedAt", "Ta poprawka niczego nie zmienia");
          }
          // Czas po przyjęciu wszystkich zgłoszonych poprawek: można skrócić jeden wpis i dodać drugi za jednym razem.
          const pending = await tx.timeCorrection.findMany({
            where: { accountId: caller.accountId, status: "PENDING", entryId: { not: entryId } },
          });
          const replaced = pending.filter((row) => row.action !== "ADD").map((row) => row.entryId);
          const overlaps =
            (await tx.timeEntry.count({
              where: overlappingEntries(caller.employeeId, proposed, [entryId, ...replaced]),
            })) > 0 ||
            pending.some(
              (row) => row.startedAt && rangesOverlap({ startedAt: row.startedAt, endedAt: row.endedAt }, proposed),
            );
          if (overlaps) throw conflict(OVERLAP_MESSAGE);
        }

        const row = await tx.timeCorrection.create({
          data: {
            id: uuidv7(now.getTime()),
            organizationId: caller.organizationId,
            accountId: caller.accountId,
            employeeId: caller.employeeId,
            action: input.action,
            entryId,
            ...(original
              ? {
                  originalKind: original.kind,
                  originalStartedAt: original.startedAt,
                  originalEndedAt: original.endedAt,
                }
              : {}),
            ...proposed,
            reason: input.reason,
          },
        });
        return serializeCorrection(row);
      }),
    );
  } catch (error) {
    // Indeks time_corrections_one_pending_per_entry_idx
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw conflict("Ten wpis ma już poprawkę, która czeka na decyzję");
    }
    throw error;
  }
}

/** Wycofanie własnej nierozpatrzonej poprawki (`POST /api/v1/time/corrections/{correctionId}/withdraw`). */
export async function withdrawTimeCorrection(caller: Caller, correctionId: string): Promise<TimeCorrection> {
  await assertTimePermission(caller, TIMOTIME_PERMISSIONS.keys["entries.write_own"]);
  return withUser(getDb(), caller, async (tx) => {
    const where = { id: correctionId, accountId: caller.accountId };
    const { count } = await tx.timeCorrection.updateMany({
      where: { ...where, status: "PENDING" },
      data: { status: "WITHDRAWN" },
    });
    const row = await tx.timeCorrection.findFirst({ where });
    if (!row) throw new ApiFailure(404, "NOT_FOUND", CORRECTION_NOT_FOUND_MESSAGE);
    if (count === 0) throw conflict("Ta poprawka jest już rozpatrzona albo wycofana");
    return serializeCorrection(row);
  });
}

/** Zapis wpisu dokładnie na wartości z poprawki; tylko na to pozwala wtedy RLS. */
async function applyCorrection(tx: Tx, correction: TimeCorrectionRow): Promise<void> {
  const { entryId: id, organizationId, accountId, employeeId, kind, startedAt, endedAt, note } = correction;
  const proposed = kind && startedAt && endedAt ? { kind, startedAt, endedAt, note } : null;
  if (proposed && (await tx.timeEntry.count({ where: overlappingEntries(employeeId, proposed, [id]) })) > 0) {
    throw conflict(`${OVERLAP_MESSAGE}. Rozpatrz najpierw poprawkę tamtego wpisu albo odrzuć tę.`);
  }
  if (correction.action === "ADD") {
    await tx.timeEntry.create({ data: { id, organizationId, accountId, employeeId, ...proposed! } });
    return;
  }
  const unchanged = {
    id,
    kind: correction.originalKind!,
    startedAt: correction.originalStartedAt!,
    endedAt: correction.originalEndedAt!,
  };
  const { count } = proposed
    ? await tx.timeEntry.updateMany({ where: unchanged, data: proposed })
    : await tx.timeEntry.deleteMany({ where: unchanged });
  if (count !== 1) throw conflict("Ten wpis zmienił się od zgłoszenia poprawki. Odrzuć ją i poproś o nową.");
}

/** Przyjęcie albo odrzucenie poprawki osoby z zakresu (`POST /api/v1/team/corrections/{correctionId}/decision`). */
export async function decideTimeCorrection(
  caller: Caller,
  correctionId: string,
  input: DecideTimeCorrectionInput,
  options: CorrectionOptions = {},
): Promise<TimeCorrection> {
  const { scope, dbScope } = await requireApprovalScope(caller);
  const found =
    dbScope &&
    (await withTeamScope(getDb(), caller, dbScope, (tx) =>
      tx.timeCorrection.findFirst({ where: { id: correctionId }, select: { employeeId: true } }),
    ));
  if (!found) throw new ApiFailure(404, "NOT_FOUND", CORRECTION_NOT_FOUND_MESSAGE);
  const { employeeId } = found;
  assertCanDecideFor(caller, scope, employeeId);

  return mapWriteErrors(() =>
    withCorrectionDecision(getDb(), caller, { correctionId, employeeId }, async (tx) => {
      await lockEmployeeTime(tx, caller.organizationId, employeeId);
      const correction = await tx.timeCorrection.findUniqueOrThrow({ where: { id: correctionId } });
      if (correction.status !== "PENDING") throw conflict("Ta poprawka jest już rozpatrzona albo wycofana");
      if (input.decision === "ACCEPT") await applyCorrection(tx, correction);
      const row = await tx.timeCorrection.update({
        where: { id: correctionId },
        data: {
          status: input.decision === "ACCEPT" ? "ACCEPTED" : "REJECTED",
          decidedByAccountId: caller.accountId,
          decidedAt: options.now ?? new Date(),
          decisionNote: input.decision === "REJECT" ? input.note : null,
        },
      });
      return serializeCorrection(row);
    }),
  );
}
