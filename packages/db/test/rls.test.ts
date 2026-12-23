import { afterAll, describe, expect, it } from "vitest";
import {
  createDb,
  uuidv7,
  withCorrectionDecision,
  withEventSync,
  withReportScheduler,
  withTeamScope,
  withTimesheetApproval,
  withUser,
  type Actor,
  type Tx,
} from "../src/index.js";

// Rola aplikacji (timo_time_app): RLS obowiązuje ją zawsze. Lokalnie: pnpm db:up && pnpm db:migrate.
const url =
  process.env.TIMOTIME_TEST_APP_DATABASE_URL ??
  "postgresql://timo_time_app:timo_time_app@localhost:5435/timo_time_test";
const db = createDb(url);

const acme = uuidv7();
const globex = uuidv7();
const anna: Actor = { organizationId: acme, accountId: uuidv7() };
const bartek: Actor = { organizationId: acme, accountId: uuidv7() };
const jan: Actor = { organizationId: acme, accountId: uuidv7() };
const piotr: Actor = { organizationId: acme, accountId: uuidv7() };
const celina: Actor = { organizationId: globex, accountId: uuidv7() };

const annaEmployeeId = uuidv7();
const piotrEmployeeId = uuidv7();
const janEmployeeId = uuidv7();
const celinaEmployeeId = uuidv7();

const entry = (actor: Actor, overrides: { employeeId?: string; endedAt?: Date | null; note?: string | null } = {}) => ({
  id: uuidv7(),
  organizationId: actor.organizationId,
  accountId: actor.accountId,
  employeeId: overrides.employeeId ?? uuidv7(),
  kind: "WORK" as const,
  startedAt: new Date("2026-11-24T08:00:00.000Z"),
  endedAt: overrides.endedAt === undefined ? new Date("2026-11-24T12:00:00.000Z") : overrides.endedAt,
  note: overrides.note ?? null,
});

afterAll(async () => {
  for (const actor of [anna, bartek, jan, piotr, celina]) {
    await withUser(db, actor, (tx) => tx.timeEntry.deleteMany({}));
  }
  for (const orgId of [acme, globex]) {
    await withEventSync(db, orgId, (tx) => tx.employeeAbsence.deleteMany({}));
    await withEventSync(db, orgId, (tx) => tx.taskTimeDailyTotal.deleteMany({}));
  }
  for (const actor of [anna, jan, celina]) {
    await withUser(db, actor, (tx) => tx.reportEmailSubscription.deleteMany({}));
  }
  await db.session.deleteMany({ where: { organizationId: { in: [acme, globex] } } });
  await db.$disconnect();
});

describe("RLS: wpisy czasu pracy widzi i zmienia tylko ich właściciel w swojej firmie", () => {
  it("Anna widzi swój wpis, Bartek z tej samej firmy i Celina z innej nie", async () => {
    const own = await withUser(db, anna, (tx) => tx.timeEntry.create({ data: entry(anna) }));
    expect(await withUser(db, anna, (tx) => tx.timeEntry.count())).toBe(1);
    expect(await withUser(db, bartek, (tx) => tx.timeEntry.findUnique({ where: { id: own.id } }))).toBeNull();
    expect(await withUser(db, celina, (tx) => tx.timeEntry.count())).toBe(0);
    // Bez ustawionej osoby i firmy baza nie zwraca nic
    expect(await db.timeEntry.count()).toBe(0);
  });

  it("nie da się zapisać wpisu w cudzym imieniu ani zmienić cudzego", async () => {
    await expect(withUser(db, anna, (tx) => tx.timeEntry.create({ data: entry(bartek) }))).rejects.toThrow();
    await expect(withUser(db, anna, (tx) => tx.timeEntry.create({ data: entry(celina) }))).rejects.toThrow();

    const bartekEntry = await withUser(db, bartek, (tx) => tx.timeEntry.create({ data: entry(bartek) }));
    const changed = await withUser(db, anna, (tx) =>
      tx.timeEntry.updateMany({ where: { id: bartekEntry.id }, data: { note: "zmienione" } }),
    );
    expect(changed.count).toBe(0);
    const removed = await withUser(db, celina, (tx) => tx.timeEntry.deleteMany({ where: { id: bartekEntry.id } }));
    expect(removed.count).toBe(0);
  });

  it("indeks częściowy blokuje dwa otwarte wpisy tej samej osoby", async () => {
    await withUser(db, celina, (tx) => tx.timeEntry.create({ data: entry(celina, { endedAt: null }) }));
    await expect(
      withUser(db, celina, (tx) => tx.timeEntry.create({ data: entry(celina, { endedAt: null }) })),
    ).rejects.toThrow();
  });

  it("sesje przeglądarki są dostępne po identyfikatorze bez ustawionej firmy", async () => {
    const id = `skrot-${uuidv7()}`;
    await db.session.create({
      data: {
        id,
        accountId: anna.accountId,
        organizationId: acme,
        expiresAt: new Date(Date.now() + 60_000),
        data: "x",
      },
    });
    expect((await db.session.findUnique({ where: { id } }))?.accountId).toBe(anna.accountId);
    await db.session.delete({ where: { id } });
  });

  it("rola aplikacji nie widzi historii migracji", async () => {
    await expect(db.$queryRaw`SELECT count(*) FROM public._prisma_migrations`).rejects.toThrow(/permission denied/);
  });
});

describe("RLS: odczyt wpisów zespołu przez withTeamScope", () => {
  it("zakres EMPLOYEES widzi tylko wskazanych pracowników tej samej firmy, nigdy innej firmy", async () => {
    const annaRow = await withUser(db, anna, (tx) =>
      tx.timeEntry.create({ data: entry(anna, { employeeId: annaEmployeeId }) }),
    );
    const piotrRow = await withUser(db, piotr, (tx) =>
      tx.timeEntry.create({ data: entry(piotr, { employeeId: piotrEmployeeId }) }),
    );
    const celinaRow = await withUser(db, celina, (tx) =>
      tx.timeEntry.create({ data: entry(celina, { employeeId: celinaEmployeeId }) }),
    );

    // Bez withTeamScope Jan nie widzi żadnych cudzych wpisów
    expect(await withUser(db, jan, (tx) => tx.timeEntry.findMany())).toEqual([]);

    // Nawet podanie employeeId Celiny z innej firmy nie ujawnia jej wpisu (separacja organization_id)
    const visible = await withTeamScope(
      db,
      jan,
      { type: "EMPLOYEES", employeeIds: [annaEmployeeId, celinaEmployeeId] },
      (tx) => tx.timeEntry.findMany({ orderBy: { id: "asc" } }),
    );
    const visibleIds = visible.map((row) => row.id);
    expect(visibleIds).toContain(annaRow.id);
    expect(visibleIds).not.toContain(piotrRow.id);
    expect(visibleIds).not.toContain(celinaRow.id);

    // Pusta lista employeeIds nie rozszerza widoczności
    const emptyScope = await withTeamScope(db, jan, { type: "EMPLOYEES", employeeIds: [] }, (tx) =>
      tx.timeEntry.findMany(),
    );
    expect(emptyScope).toEqual([]);

    // Po zakończeniu transakcji withTeamScope zmienne znikają i nie przeciekają na kolejne zapytania
    expect(await withUser(db, jan, (tx) => tx.timeEntry.findMany())).toEqual([]);
    expect(await db.timeEntry.count()).toBe(0);
  });

  it("zakres ALL widzi wszystkich pracowników firmy i nigdy innej firmy", async () => {
    const allAcme = await withTeamScope(db, jan, { type: "ALL" }, (tx) => tx.timeEntry.findMany());
    const orgIds = new Set(allAcme.map((row) => row.organizationId));
    expect(orgIds).toEqual(new Set([acme]));
    expect(allAcme.some((row) => row.employeeId === annaEmployeeId)).toBe(true);
    expect(allAcme.some((row) => row.employeeId === piotrEmployeeId)).toBe(true);
    expect(allAcme.some((row) => row.employeeId === celinaEmployeeId)).toBe(false);
  });

  it("zapisy w withTeamScope nadal dotyczą wyłącznie własnych wpisów właściciela", async () => {
    const annaRows = await withUser(db, anna, (tx) => tx.timeEntry.findMany({ where: { employeeId: annaEmployeeId } }));
    const annaEntry = annaRows[0]!;

    // Nie da się utworzyć wpisu w imieniu Anny ani zmodyfikować czy usunąć jej wpisu
    await expect(
      withTeamScope(db, jan, { type: "ALL" }, (tx) =>
        tx.timeEntry.create({ data: entry(anna, { employeeId: annaEmployeeId }) }),
      ),
    ).rejects.toThrow();

    const updated = await withTeamScope(db, jan, { type: "ALL" }, (tx) =>
      tx.timeEntry.updateMany({ where: { id: annaEntry.id }, data: { note: "zmiana kierownika" } }),
    );
    expect(updated.count).toBe(0);

    const deleted = await withTeamScope(db, jan, { type: "ALL" }, (tx) =>
      tx.timeEntry.deleteMany({ where: { id: annaEntry.id } }),
    );
    expect(deleted.count).toBe(0);

    // Własny wpis Jana nadal przechodzi INSERT ... RETURNING, UPDATE i DELETE
    const own = await withTeamScope(db, jan, { type: "ALL" }, (tx) =>
      tx.timeEntry.create({ data: entry(jan, { employeeId: janEmployeeId }) }),
    );
    expect(own.accountId).toBe(jan.accountId);
    const ownUpdated = await withTeamScope(db, jan, { type: "ALL" }, (tx) =>
      tx.timeEntry.update({ where: { id: own.id }, data: { note: "własna notatka" } }),
    );
    expect(ownUpdated.note).toBe("własna notatka");
    const ownDeleted = await withTeamScope(db, jan, { type: "ALL" }, (tx) =>
      tx.timeEntry.deleteMany({ where: { id: own.id } }),
    );
    expect(ownDeleted.count).toBe(1);
  });

  it("odrzuca niepoprawny UUID przed wysłaniem zapytania do bazy", async () => {
    await expect(
      withTeamScope(db, jan, { type: "EMPLOYEES", employeeIds: ["nie-uuid"] }, (tx) => tx.timeEntry.findMany()),
    ).rejects.toThrow(/UUID/);
  });
});

describe("RLS: nieobecności z HiraHR (employee_absences)", () => {
  const absenceData = (organizationId: string, employeeId: string, resourceId = uuidv7()) => ({
    organizationId,
    resourceId,
    employeeId,
    startDate: "2026-12-07",
    endDate: "2026-12-11",
    resourceVersion: 1,
  });

  it("zapisuje i usuwa nieobecność tylko przez withEventSync dla własnej firmy, blokuje zapisy w withUser i withTeamScope", async () => {
    const annaAbsenceId = uuidv7();
    const celinaAbsenceId = uuidv7();

    await withEventSync(db, acme, (tx) =>
      tx.employeeAbsence.create({ data: absenceData(acme, annaEmployeeId, annaAbsenceId) }),
    );
    await withEventSync(db, globex, (tx) =>
      tx.employeeAbsence.create({ data: absenceData(globex, celinaEmployeeId, celinaAbsenceId) }),
    );

    // Próba zapisu w imieniu innej firmy pod withEventSync jest odrzucana przez RLS
    await expect(
      withEventSync(db, acme, (tx) => tx.employeeAbsence.create({ data: absenceData(globex, celinaEmployeeId) })),
    ).rejects.toThrow();

    // Zwykły użytkownik i kierownik nie mogą zapisywać ani usuwać nieobecności
    await expect(
      withUser(db, anna, (tx) => tx.employeeAbsence.create({ data: absenceData(acme, annaEmployeeId) })),
    ).rejects.toThrow();
    await expect(
      withTeamScope(db, jan, { type: "ALL" }, (tx) =>
        tx.employeeAbsence.create({ data: absenceData(acme, annaEmployeeId) }),
      ),
    ).rejects.toThrow();
    expect((await withTeamScope(db, jan, { type: "ALL" }, (tx) => tx.employeeAbsence.deleteMany({}))).count).toBe(0);

    // Bez kontekstu albo przez withUser nie widać żadnych nieobecności
    expect(await db.employeeAbsence.count()).toBe(0);
    expect(await withUser(db, anna, (tx) => tx.employeeAbsence.findMany())).toEqual([]);

    // withTeamScope (ALL) widzi wyłącznie nieobecności własnej firmy
    const allAcme = await withTeamScope(db, jan, { type: "ALL" }, (tx) => tx.employeeAbsence.findMany());
    expect(allAcme.map((row) => row.resourceId)).toEqual([annaAbsenceId]);

    // withTeamScope (EMPLOYEES) filtruje po employeeId i nadal izoluje firmy
    const scoped = await withTeamScope(
      db,
      jan,
      { type: "EMPLOYEES", employeeIds: [annaEmployeeId, celinaEmployeeId] },
      (tx) => tx.employeeAbsence.findMany(),
    );
    expect(scoped.map((row) => row.resourceId)).toEqual([annaAbsenceId]);

    const otherUnit = await withTeamScope(db, jan, { type: "EMPLOYEES", employeeIds: [piotrEmployeeId] }, (tx) =>
      tx.employeeAbsence.findMany(),
    );
    expect(otherUnit).toEqual([]);

    // withEventSync firmy Acme nie usuwa nieobecności firmy Globex
    const foreignDelete = await withEventSync(db, acme, (tx) =>
      tx.employeeAbsence.deleteMany({ where: { resourceId: celinaAbsenceId } }),
    );
    expect(foreignDelete.count).toBe(0);

    // Odrzuca niepoprawny UUID firmy
    await expect(withEventSync(db, "nie-uuid", (tx) => tx.employeeAbsence.findMany())).rejects.toThrow(/UUID/);
  });
});

describe("RLS: dzienne sumy czasu na zadaniach z KivoTasks (task_time_daily_totals, ADR-0115)", () => {
  const total = (organizationId: string, employeeId: string, minutes = 410) => ({
    organizationId,
    employeeId,
    workDate: "2026-12-16",
    minutes,
    resourceVersion: 1,
  });

  it("zapisuje sumy tylko w withEventSync własnej firmy, a czyta je w zakresie zespołu", async () => {
    await withEventSync(db, acme, (tx) => tx.taskTimeDailyTotal.create({ data: total(acme, annaEmployeeId) }));
    await withEventSync(db, globex, (tx) => tx.taskTimeDailyTotal.create({ data: total(globex, celinaEmployeeId) }));

    // Zapis dla innej firmy, zapis w withUser i wartości spoza zakresu są odrzucane
    await expect(
      withEventSync(db, acme, (tx) => tx.taskTimeDailyTotal.create({ data: total(globex, uuidv7()) })),
    ).rejects.toThrow();
    await expect(
      withUser(db, anna, (tx) => tx.taskTimeDailyTotal.create({ data: total(acme, piotrEmployeeId) })),
    ).rejects.toThrow();
    await expect(
      withEventSync(db, acme, (tx) => tx.taskTimeDailyTotal.create({ data: total(acme, janEmployeeId, 1441) })),
    ).rejects.toThrow();
    await expect(
      withEventSync(db, acme, (tx) =>
        tx.taskTimeDailyTotal.create({ data: { ...total(acme, janEmployeeId), workDate: "16.12.2026" } }),
      ),
    ).rejects.toThrow();

    // Zakres zespołu: ALL widzi firmę, EMPLOYEES tylko wskazane osoby, withUser i brak kontekstu nic
    expect(
      await withTeamScope(db, jan, { type: "ALL" }, (tx) =>
        tx.taskTimeDailyTotal.count({ where: { organizationId: acme } }),
      ),
    ).toBe(1);
    expect(
      await withTeamScope(db, jan, { type: "EMPLOYEES", employeeIds: [piotrEmployeeId] }, (tx) =>
        tx.taskTimeDailyTotal.count(),
      ),
    ).toBe(0);
    expect(
      await withTeamScope(db, anna, { type: "EMPLOYEES", employeeIds: [annaEmployeeId] }, (tx) =>
        tx.taskTimeDailyTotal.findMany({ select: { minutes: true } }),
      ),
    ).toEqual([{ minutes: 410 }]);
    expect(await withUser(db, anna, (tx) => tx.taskTimeDailyTotal.count())).toBe(0);
    expect(await db.taskTimeDailyTotal.count()).toBe(0);
    expect(await withTeamScope(db, celina, { type: "ALL" }, (tx) => tx.taskTimeDailyTotal.count())).toBe(1);
  });
});

describe("RLS: ustawienia e-maila z raportem (report_email_subscriptions, ADR-0115)", () => {
  it("osoba widzi i zmienia tylko swoje ustawienie, a harmonogram czyta wszystkie i zmienia tylko okres wysyłki", async () => {
    await withUser(db, jan, (tx) =>
      tx.reportEmailSubscription.create({
        data: { organizationId: acme, accountId: jan.accountId, frequency: "WEEKLY", weekday: 1 },
      }),
    );
    await withUser(db, celina, (tx) =>
      tx.reportEmailSubscription.create({
        data: { organizationId: globex, accountId: celina.accountId, frequency: "MONTHLY", monthDay: 1 },
      }),
    );

    // Anna z tej samej firmy nie widzi ustawienia Jana i nie zapisze ustawienia za Jana
    expect(await withUser(db, anna, (tx) => tx.reportEmailSubscription.count())).toBe(0);
    await expect(
      withUser(db, anna, (tx) =>
        tx.reportEmailSubscription.create({
          data: { organizationId: acme, accountId: jan.accountId, frequency: "WEEKLY", weekday: 5 },
        }),
      ),
    ).rejects.toThrow();
    expect(await withUser(db, jan, (tx) => tx.reportEmailSubscription.count())).toBe(1);
    expect(await withTeamScope(db, jan, { type: "ALL" }, (tx) => tx.reportEmailSubscription.count())).toBe(1);

    // CHECK: dzień tygodnia tylko przy WEEKLY, dzień miesiąca 1–28 tylko przy MONTHLY
    for (const data of [
      { frequency: "WEEKLY" as const, weekday: 8 },
      { frequency: "WEEKLY" as const, weekday: 1, monthDay: 1 },
      { frequency: "MONTHLY" as const, monthDay: 29 },
      { frequency: "MONTHLY" as const },
    ]) {
      await expect(
        withUser(db, anna, (tx) =>
          tx.reportEmailSubscription.create({ data: { organizationId: acme, accountId: anna.accountId, ...data } }),
        ),
      ).rejects.toThrow();
    }

    // Harmonogram widzi ustawienia obu firm i zapisuje okres wysyłki, ale nie zmieni częstotliwości i nie doda wiersza
    const seen = await withReportScheduler(db, (tx) =>
      tx.reportEmailSubscription.findMany({ where: { organizationId: { in: [acme, globex] } } }),
    );
    expect(seen).toHaveLength(2);
    await withReportScheduler(db, (tx) =>
      tx.reportEmailSubscription.update({
        where: { organizationId_accountId: { organizationId: acme, accountId: jan.accountId } },
        data: { lastSentPeriod: "2026-W51" },
      }),
    );
    expect(
      await withUser(db, jan, (tx) => tx.reportEmailSubscription.findMany({ select: { lastSentPeriod: true } })),
    ).toEqual([{ lastSentPeriod: "2026-W51" }]);
    await expect(
      withReportScheduler(db, (tx) =>
        tx.reportEmailSubscription.update({
          where: { organizationId_accountId: { organizationId: acme, accountId: jan.accountId } },
          data: { weekday: 3 },
        }),
      ),
    ).rejects.toThrow(/okres ostatniej wysyłki/);
    await expect(
      withReportScheduler(db, (tx) =>
        tx.reportEmailSubscription.create({
          data: { organizationId: acme, accountId: anna.accountId, frequency: "WEEKLY", weekday: 1 },
        }),
      ),
    ).rejects.toThrow();
    expect(await withReportScheduler(db, (tx) => tx.taskTimeDailyTotal.count())).toBe(0);
    expect(await db.reportEmailSubscription.count()).toBe(0);
  });
});

describe("tryb wsparcia (ADR-0119): baza odrzuca zapis osoby z `readOnly`", () => {
  const operator: Actor = { organizationId: acme, accountId: uuidv7(), readOnly: true };
  const ids = { correctionId: uuidv7(), employeeId: uuidv7() };

  it.each<[string, <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>]>([
    ["withUser", (fn) => withUser(db, operator, fn)],
    ["withTeamScope", (fn) => withTeamScope(db, operator, { type: "ALL" }, fn)],
    ["withCorrectionDecision", (fn) => withCorrectionDecision(db, operator, ids, fn)],
    ["withTimesheetApproval", (fn) => withTimesheetApproval(db, operator, ids.employeeId, fn)],
  ])("%s czyta, ale niczego nie zapisze", async (_name, run) => {
    await expect(run((tx) => tx.timeEntry.count())).resolves.toBeGreaterThanOrEqual(0);
    await expect(run((tx) => tx.timeEntry.create({ data: entry(operator) }))).rejects.toThrow(/read-only transaction/);
    await expect(
      run(async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ WRITE`;
        return tx.timeEntry.create({ data: entry(operator) });
      }),
    ).rejects.toThrow();
  });
});
