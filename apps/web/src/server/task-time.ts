import "server-only";
import { TaskTimeQuery, TIMOTIME_PERMISSIONS, type TaskTimeList } from "@timotime/contracts";
import { withTeamScope } from "@timotime/db";
import type { Caller } from "./auth";
import { getDb } from "./db";
import { assertTimePermission } from "./permissions";

/**
 * Czy firma ma już jakąkolwiek dzienną sumę czasu na zadaniach z KivoTasks (K-10, ADR-0115). Bez niej interfejs
 * nie pokazuje porównania ani ustawienia e-maila. Zakres `ALL` służy tu tylko odpowiedzi tak albo nie: żadne
 * dane osób nie opuszczają funkcji. Przy błędzie bazy odpowiada `false`, żeby `GET /api/v1/me` działało dalej.
 */
export async function organizationHasTaskTime(caller: Caller): Promise<boolean> {
  try {
    const row = await withTeamScope(getDb(), caller, { type: "ALL" }, (tx) =>
      tx.taskTimeDailyTotal.findFirst({
        where: { organizationId: caller.organizationId },
        select: { organizationId: true },
      }),
    );
    return row !== null;
  } catch (error) {
    console.warn(
      `[timotime.task-time] Nie udało się sprawdzić czasu na zadaniach firmy (${error instanceof Error ? error.name : "UnknownError"}).`,
    );
    return false;
  }
}

/**
 * Własne dzienne sumy czasu na zadaniach w KivoTasks dla „Mój czas” (dni `[from, to]` włącznie, maks. 31).
 * Wymaga `timotime.entries.read_own` (sprawdzane przed walidacją zapytania); RLS pokazuje wyłącznie wiersze
 * osoby z tokenu albo sesji.
 */
export async function listMyTaskTime(caller: Caller, rawQuery: unknown): Promise<TaskTimeList> {
  await assertTimePermission(caller, TIMOTIME_PERMISSIONS.keys["entries.read_own"]);
  const query = TaskTimeQuery.parse(rawQuery);
  const rows = await withTeamScope(getDb(), caller, { type: "EMPLOYEES", employeeIds: [caller.employeeId] }, (tx) =>
    tx.taskTimeDailyTotal.findMany({
      where: {
        organizationId: caller.organizationId,
        employeeId: caller.employeeId,
        workDate: { gte: query.from, lte: query.to },
      },
      orderBy: { workDate: "asc" },
      select: { workDate: true, minutes: true },
    }),
  );
  return {
    from: query.from,
    to: query.to,
    days: rows.map((row) => ({ date: row.workDate, minutes: row.minutes })),
  };
}
