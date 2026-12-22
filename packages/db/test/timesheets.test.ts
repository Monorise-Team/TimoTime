import { afterAll, describe, expect, it } from "vitest";
import {
  createDb,
  lockEmployeeTime,
  uuidv7,
  withCorrectionDecision,
  withOutboxWorker,
  withTeamScope,
  withTimesheetApproval,
  withUser,
  type Actor,
  type Tx,
} from "../src/index.js";

// Miesiąc w TimoTime (K-11, ADR-0122): poprawki, zatwierdzone miesiące i skrzynka nadawcza.
// Rola aplikacji (timo_time_app): RLS obowiązuje ją zawsze. Lokalnie: pnpm db:up && pnpm db:migrate.
const url =
  process.env.TIMOTIME_TEST_APP_DATABASE_URL ??
  "postgresql://timo_time_app:timo_time_app@localhost:5435/timo_time_test";
const db = createDb(url);

type Person = Actor & { readonly employeeId: string };

const acme = uuidv7();
const globex = uuidv7();
const person = (organizationId: string): Person => ({ organizationId, accountId: uuidv7(), employeeId: uuidv7() });
/** Jan kieruje działem Anny, Bartek jest poza jego zakresem, Celina pracuje w innej firmie. */
const anna = person(acme);
const bartek = person(acme);
const jan = person(acme);
const celina = person(globex);

const at = (value: string) => new Date(`${value}Z`);
const november = {
  month: "2026-11",
  timeZone: "Europe/Warsaw",
  periodStart: at("2026-10-31T23:00:00"),
  periodEnd: at("2026-11-30T23:00:00"),
};

function entryOf(owner: Person, startedAt: Date, endedAt: Date | null, id = uuidv7()) {
  return {
    id,
    organizationId: owner.organizationId,
    accountId: owner.accountId,
    employeeId: owner.employeeId,
    kind: "WORK" as const,
    startedAt,
    endedAt,
    note: null,
  };
}

function additionOf(owner: Person, startedAt: Date, endedAt: Date) {
  return {
    id: uuidv7(),
    organizationId: owner.organizationId,
    accountId: owner.accountId,
    employeeId: owner.employeeId,
    action: "ADD" as const,
    entryId: uuidv7(),
    kind: "WORK" as const,
    startedAt,
    endedAt,
    reason: "Brak wpisu z tego dnia",
  };
}

function approvalOf(owner: Person, by: Person) {
  return {
    organizationId: owner.organizationId,
    employeeId: owner.employeeId,
    accountId: owner.accountId,
    ...november,
    status: "APPROVED" as const,
    revision: 1,
    resourceVersion: 1,
    days: [],
    totals: {},
    approvedByAccountId: by.accountId,
    approvedAt: at("2026-12-02T08:00:00"),
  };
}

const monthKey = (owner: Person) => ({
  organizationId_employeeId_month: {
    organizationId: owner.organizationId,
    employeeId: owner.employeeId,
    month: november.month,
  },
});

const reopenedBy = (by: Person) => ({
  status: "REOPENED" as const,
  resourceVersion: { increment: 1 },
  reopenedByAccountId: by.accountId,
  reopenedAt: at("2026-12-03T08:00:00"),
  reopenReason: "Brakujący wpis z 12 listopada",
});

const accepted = (by: Person) => ({
  status: "ACCEPTED" as const,
  decidedByAccountId: by.accountId,
  decidedAt: at("2026-12-02T08:00:00"),
});

/** Zapis, który baza ma odrzucić albo pominąć: wyjątek albo zero zmienionych wierszy. */
async function changedRows(work: () => Promise<{ count: number }>): Promise<number> {
  try {
    return (await work()).count;
  } catch {
    return 0;
  }
}

const eventOf = (owner: Person, resourceVersion: number) => ({
  id: uuidv7(),
  organizationId: owner.organizationId,
  type: "timotime.timesheet.approved",
  version: 1,
  resourceType: "timesheet",
  resourceId: `${owner.employeeId}:${november.month}`,
  resourceVersion,
  payload: {},
  occurredAt: at("2026-12-02T08:00:00"),
});

afterAll(async () => {
  for (const owner of [anna, bartek, jan, celina]) {
    await withTimesheetApproval(db, jan, owner.employeeId, (tx) =>
      tx.timesheet.updateMany({ where: { status: "APPROVED" }, data: reopenedBy(jan) }),
    );
    await withUser(db, owner, (tx) => tx.timeEntry.deleteMany({}));
  }
  await db.$disconnect();
});

describe("Poprawki wpisów (time_corrections)", () => {
  it("osoba zgłasza poprawkę tylko za siebie, a widzi ją ona i kierownik z zakresem", async () => {
    const correction = additionOf(anna, at("2026-11-12T07:00:00"), at("2026-11-12T15:00:00"));
    await withUser(db, anna, (tx) => tx.timeCorrection.create({ data: correction }));
    const visible = (tx: Tx) => tx.timeCorrection.count({ where: { id: correction.id } });

    expect(await withUser(db, anna, visible)).toBe(1);
    expect(await withUser(db, bartek, visible)).toBe(0);
    expect(await withUser(db, celina, visible)).toBe(0);
    expect(await withTeamScope(db, jan, { type: "EMPLOYEES", employeeIds: [anna.employeeId] }, visible)).toBe(1);
    expect(await withTeamScope(db, jan, { type: "EMPLOYEES", employeeIds: [bartek.employeeId] }, visible)).toBe(0);
    expect(await withTeamScope(db, celina, { type: "ALL" }, visible)).toBe(0);
    expect(await db.timeCorrection.count()).toBe(0);

    // Za kogoś innego ani od razu jako przyjętej nie da się jej zgłosić
    const other = additionOf(bartek, at("2026-11-12T07:00:00"), at("2026-11-12T15:00:00"));
    await expect(withUser(db, anna, (tx) => tx.timeCorrection.create({ data: other }))).rejects.toThrow();
    const selfAccepted = { ...additionOf(anna, correction.startedAt, correction.endedAt), ...accepted(anna) };
    await expect(withUser(db, anna, (tx) => tx.timeCorrection.create({ data: selfAccepted }))).rejects.toThrow();
  });

  it("osoba może tylko wycofać swoją poprawkę, a rozpatrzonej nikt nie zmieni", async () => {
    const correction = additionOf(anna, at("2026-11-13T07:00:00"), at("2026-11-13T15:00:00"));
    await withUser(db, anna, (tx) => tx.timeCorrection.create({ data: correction }));
    const update = (data: object) =>
      changedRows(() =>
        withUser(db, anna, (tx) => tx.timeCorrection.updateMany({ where: { id: correction.id }, data })),
      );

    expect(await update(accepted(anna))).toBe(0);
    expect(await update({ status: "WITHDRAWN", endedAt: at("2026-11-13T19:00:00") })).toBe(0);
    expect(await update({ status: "WITHDRAWN" })).toBe(1);
    expect(await update({ status: "PENDING" })).toBe(0);

    // Usunąć ją może tylko zlecenie usunięcia danych osoby (K-26)
    await withUser(db, anna, async (tx) => {
      expect((await tx.timeCorrection.deleteMany({ where: { id: correction.id } })).count).toBe(0);
      expect(await tx.timeCorrection.count({ where: { id: correction.id } })).toBe(1);
    });
  });

  it("jeden wpis ma naraz jedną nierozpatrzoną poprawkę, a kształt poprawki pilnuje baza", async () => {
    const entryId = uuidv7();
    const removal = (overrides: object = {}) => ({
      id: uuidv7(),
      organizationId: acme,
      accountId: anna.accountId,
      employeeId: anna.employeeId,
      action: "REMOVE" as const,
      entryId,
      originalKind: "WORK" as const,
      originalStartedAt: at("2026-11-16T07:00:00"),
      originalEndedAt: at("2026-11-16T15:00:00"),
      reason: "Wpis dodany przez pomyłkę",
      ...overrides,
    });
    const create = (data: ReturnType<typeof removal>) => withUser(db, anna, (tx) => tx.timeCorrection.create({ data }));

    await create(removal());
    await expect(create(removal())).rejects.toThrow();
    await expect(create(removal({ entryId: uuidv7(), originalEndedAt: null }))).rejects.toThrow();
    await expect(create(removal({ entryId: uuidv7(), startedAt: at("2026-11-16T07:00:00") }))).rejects.toThrow();
    await expect(create(removal({ entryId: uuidv7(), reason: "" }))).rejects.toThrow();
  });
});

describe("Zapis cudzego wpisu przy przyjęciu poprawki", () => {
  it("kierownik dodaje, zmienia i usuwa wpis tylko zgodnie z poprawką wskazaną w transakcji", async () => {
    const addition = additionOf(anna, at("2026-11-17T07:00:00"), at("2026-11-17T15:00:00"));
    await withUser(db, anna, (tx) => tx.timeCorrection.create({ data: addition }));
    const target = { correctionId: addition.id, employeeId: anna.employeeId };
    const entry = entryOf(anna, addition.startedAt, addition.endedAt, addition.entryId);

    // Bez poprawki w transakcji, z innymi godzinami, dla innej osoby i z cudzą firmą zapis się nie uda
    await expect(
      withTeamScope(db, jan, { type: "ALL" }, (tx) => tx.timeEntry.create({ data: entry })),
    ).rejects.toThrow();
    for (const data of [
      { ...entry, endedAt: at("2026-11-17T19:00:00") },
      { ...entry, id: uuidv7() },
      { ...entry, note: "dopisane" },
      { ...entry, employeeId: bartek.employeeId, accountId: bartek.accountId },
    ]) {
      await expect(withCorrectionDecision(db, jan, target, (tx) => tx.timeEntry.create({ data }))).rejects.toThrow();
    }
    await expect(
      withCorrectionDecision(db, jan, { ...target, employeeId: bartek.employeeId }, (tx) =>
        tx.timeEntry.create({ data: entry }),
      ),
    ).rejects.toThrow();
    await expect(
      withCorrectionDecision(db, celina, target, (tx) => tx.timeEntry.create({ data: entry })),
    ).rejects.toThrow();

    await withCorrectionDecision(db, jan, target, async (tx) => {
      await tx.timeEntry.create({ data: entry });
      await tx.timeCorrection.update({ where: { id: addition.id }, data: accepted(jan) });
    });
    expect(await withUser(db, anna, (tx) => tx.timeEntry.count({ where: { id: entry.id } }))).toBe(1);

    // Przyjęta poprawka nie daje już żadnego prawa zapisu
    expect(
      await changedRows(() =>
        withCorrectionDecision(db, jan, target, (tx) =>
          tx.timeEntry.updateMany({ where: { id: entry.id }, data: { note: "później" } }),
        ),
      ),
    ).toBe(0);

    const original = {
      originalKind: "WORK" as const,
      originalStartedAt: entry.startedAt,
      originalEndedAt: addition.endedAt,
    };
    const change = {
      ...additionOf(anna, entry.startedAt, at("2026-11-17T16:00:00")),
      ...original,
      action: "CHANGE" as const,
      entryId: entry.id,
    };
    await withUser(db, anna, (tx) => tx.timeCorrection.create({ data: change }));
    const decideChange = (endedAt: Date) =>
      withCorrectionDecision(db, jan, { correctionId: change.id, employeeId: anna.employeeId }, async (tx) => {
        const result = await tx.timeEntry.updateMany({ where: { id: entry.id }, data: { endedAt } });
        await tx.timeCorrection.update({ where: { id: change.id }, data: accepted(jan) });
        return result;
      });
    expect(await changedRows(() => decideChange(at("2026-11-17T20:00:00")))).toBe(0);
    // Poprawka zmiany nie pozwala usunąć wpisu
    expect(
      await changedRows(() =>
        withCorrectionDecision(db, jan, { correctionId: change.id, employeeId: anna.employeeId }, (tx) =>
          tx.timeEntry.deleteMany({ where: { id: entry.id } }),
        ),
      ),
    ).toBe(0);
    expect((await decideChange(change.endedAt)).count).toBe(1);

    const removal = {
      id: uuidv7(),
      organizationId: acme,
      accountId: anna.accountId,
      employeeId: anna.employeeId,
      action: "REMOVE" as const,
      entryId: entry.id,
      ...original,
      originalEndedAt: change.endedAt,
      reason: "Praca wpisana dwa razy",
    };
    await withUser(db, anna, (tx) => tx.timeCorrection.create({ data: removal }));
    const removed = await withCorrectionDecision(
      db,
      jan,
      { correctionId: removal.id, employeeId: anna.employeeId },
      async (tx) => {
        const result = await tx.timeEntry.deleteMany({ where: { employeeId: anna.employeeId } });
        await tx.timeCorrection.update({ where: { id: removal.id }, data: accepted(jan) });
        return result;
      },
    );
    expect(removed.count).toBe(1);
  });

  it("decyzję podpisuje osoba działająca, a poprawki spoza zakresu nie da się rozpatrzyć", async () => {
    const addition = additionOf(anna, at("2026-11-18T07:00:00"), at("2026-11-18T15:00:00"));
    await withUser(db, anna, (tx) => tx.timeCorrection.create({ data: addition }));
    const decide = (actor: Person, employeeId: string, data: object) =>
      changedRows(() =>
        withCorrectionDecision(db, actor, { correctionId: addition.id, employeeId }, (tx) =>
          tx.timeCorrection.updateMany({ where: { id: addition.id }, data }),
        ),
      );
    const rejected = { status: "REJECTED", decidedAt: at("2026-12-02T08:00:00"), decisionNote: "Ten dzień był wolny" };

    expect(await decide(jan, anna.employeeId, { ...rejected, decidedByAccountId: bartek.accountId })).toBe(0);
    expect(await decide(jan, bartek.employeeId, { ...rejected, decidedByAccountId: jan.accountId })).toBe(0);
    expect(await decide(celina, anna.employeeId, { ...rejected, decidedByAccountId: celina.accountId })).toBe(0);
    expect(await decide(jan, anna.employeeId, { ...rejected, decidedByAccountId: jan.accountId })).toBe(1);
  });
});

describe("Zatwierdzony miesiąc (timesheets)", () => {
  it("zapis tylko przy zatwierdzaniu, odczyt dla osoby i zakresu zespołu, numer i wersja tylko rosną", async () => {
    const data = approvalOf(bartek, jan);
    await expect(withUser(db, bartek, (tx) => tx.timesheet.create({ data }))).rejects.toThrow();
    await expect(withTeamScope(db, jan, { type: "ALL" }, (tx) => tx.timesheet.create({ data }))).rejects.toThrow();
    await expect(
      withTimesheetApproval(db, jan, anna.employeeId, (tx) => tx.timesheet.create({ data })),
    ).rejects.toThrow();
    await expect(
      withTimesheetApproval(db, jan, bartek.employeeId, (tx) =>
        tx.timesheet.create({ data: { ...data, approvedByAccountId: anna.accountId } }),
      ),
    ).rejects.toThrow();
    await withTimesheetApproval(db, jan, bartek.employeeId, (tx) => tx.timesheet.create({ data }));

    const count = (tx: Tx) => tx.timesheet.count();
    expect(await withUser(db, bartek, count)).toBe(1);
    expect(await withUser(db, anna, count)).toBe(0);
    expect(await withTeamScope(db, jan, { type: "EMPLOYEES", employeeIds: [anna.employeeId] }, count)).toBe(0);
    expect(await withTeamScope(db, celina, { type: "ALL" }, count)).toBe(0);

    const update = (patch: object) =>
      changedRows(() =>
        withTimesheetApproval(db, jan, bartek.employeeId, (tx) =>
          tx.timesheet.updateMany({ where: { month: november.month }, data: patch }),
        ),
      );
    const approvedAgain = {
      status: "APPROVED",
      resourceVersion: { increment: 1 },
      reopenedByAccountId: null,
      reopenedAt: null,
      reopenReason: null,
      approvedByAccountId: jan.accountId,
    };
    // Bez ponownego otwarcia, bez powodu, ze zmienionymi dniami albo bez nowej wersji baza odrzuca zmianę
    expect(await update({ days: [{ workMinutes: 1 }], resourceVersion: { increment: 1 } })).toBe(0);
    expect(await update({ ...reopenedBy(jan), reopenReason: null })).toBe(0);
    expect(await update({ ...reopenedBy(jan), days: [{ workMinutes: 1 }] })).toBe(0);
    expect(await update({ ...reopenedBy(jan), resourceVersion: 1 })).toBe(0);
    expect(await update(reopenedBy(jan))).toBe(1);
    expect(await update(approvedAgain)).toBe(0);
    expect(await update({ ...approvedAgain, revision: { increment: 1 } })).toBe(1);

    const row = await withUser(db, bartek, (tx) => tx.timesheet.findUniqueOrThrow({ where: monthKey(bartek) }));
    expect(row).toMatchObject({ status: "APPROVED", revision: 2, resourceVersion: 3 });
  });

  it("zamyka wpisy i poprawki z miesiąca, także na granicy, aż do ponownego otwarcia", async () => {
    const inside = entryOf(jan, at("2026-11-20T07:00:00"), at("2026-11-20T15:00:00"));
    const outside = entryOf(jan, at("2026-12-01T07:00:00"), at("2026-12-01T15:00:00"));
    await withUser(db, jan, (tx) => tx.timeEntry.createMany({ data: [inside, outside] }));
    await withTimesheetApproval(db, anna, jan.employeeId, (tx) => tx.timesheet.create({ data: approvalOf(jan, anna) }));
    const asJan = <T>(work: (tx: Tx) => Promise<T>) => withUser(db, jan, work);
    const closed = /TIMESHEET_CLOSED/;

    await expect(asJan((tx) => tx.timeEntry.update({ where: { id: inside.id }, data: { note: "x" } }))).rejects.toThrow(
      closed,
    );
    await expect(asJan((tx) => tx.timeEntry.delete({ where: { id: inside.id } }))).rejects.toThrow(closed);
    // Wpis z grudnia nie może wejść w listopad: praca nocna z 30 listopada kończy się o 6:00 czasu firmy
    const night = entryOf(jan, at("2026-11-30T21:00:00"), at("2026-12-01T05:00:00"));
    await expect(asJan((tx) => tx.timeEntry.create({ data: night }))).rejects.toThrow(closed);
    await expect(
      asJan((tx) => tx.timeEntry.update({ where: { id: outside.id }, data: { startedAt: at("2026-11-30T22:59:00") } })),
    ).rejects.toThrow(closed);
    await expect(
      asJan((tx) =>
        tx.timeCorrection.create({ data: additionOf(jan, at("2026-11-23T07:00:00"), at("2026-11-23T15:00:00")) }),
      ),
    ).rejects.toThrow(closed);

    // Dokładnie od północy 1 grudnia w strefie firmy wpisy są otwarte
    await asJan((tx) => tx.timeEntry.create({ data: entryOf(jan, november.periodEnd, at("2026-12-01T01:00:00")) }));
    await asJan((tx) => tx.timeEntry.update({ where: { id: outside.id }, data: { note: "grudzień" } }));

    await withTimesheetApproval(db, anna, jan.employeeId, (tx) =>
      tx.timesheet.update({ where: monthKey(jan), data: reopenedBy(anna) }),
    );
    await asJan((tx) => tx.timeEntry.update({ where: { id: inside.id }, data: { note: "poprawione" } }));
  });

  it("zmiana wpisu w trakcie zatwierdzania czeka i trafia na zamknięty miesiąc", async () => {
    const late = entryOf(anna, at("2026-11-24T07:00:00"), at("2026-11-24T15:00:00"));
    let approvalCounted!: () => void;
    const counted = new Promise<void>((resolve) => (approvalCounted = resolve));
    let settled = false;

    const approval = withTimesheetApproval(db, jan, anna.employeeId, async (tx) => {
      await lockEmployeeTime(tx, acme, anna.employeeId);
      approvalCounted();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settled).toBe(false);
      await tx.timesheet.create({ data: approvalOf(anna, jan) });
    });
    await counted;
    const write = withUser(db, anna, (tx) => tx.timeEntry.create({ data: late })).finally(() => (settled = true));

    await expect(write).rejects.toThrow(/TIMESHEET_CLOSED/);
    await approval;
    expect(await withUser(db, anna, (tx) => tx.timeEntry.count({ where: { id: late.id } }))).toBe(0);
  });
});

describe("Skrzynka nadawcza zdarzeń (outbox_events)", () => {
  it("zdarzenie powstaje tylko przy zatwierdzaniu, a wysyłka zmienia tylko stan", async () => {
    const event = eventOf(anna, 1);
    await expect(withUser(db, anna, (tx) => tx.outboxEvent.create({ data: event }))).rejects.toThrow();
    await expect(
      withTimesheetApproval(db, celina, anna.employeeId, (tx) => tx.outboxEvent.create({ data: event })),
    ).rejects.toThrow();
    await expect(
      withTimesheetApproval(db, jan, anna.employeeId, (tx) =>
        tx.outboxEvent.create({ data: { ...event, type: "hirahr.absence.approved" } }),
      ),
    ).rejects.toThrow();
    await withTimesheetApproval(db, jan, anna.employeeId, (tx) => tx.outboxEvent.create({ data: event }));

    expect(await withUser(db, anna, (tx) => tx.outboxEvent.count())).toBe(0);
    const pending = await withOutboxWorker(db, (tx) => tx.outboxEvent.findMany({ where: { id: event.id } }));
    expect(pending).toHaveLength(1);
    await expect(
      withOutboxWorker(db, (tx) => tx.outboxEvent.update({ where: { id: event.id }, data: { payload: { a: 1 } } })),
    ).rejects.toThrow(/niezmienna/);
    await expect(withOutboxWorker(db, (tx) => tx.outboxEvent.create({ data: eventOf(anna, 2) }))).rejects.toThrow();
    await withOutboxWorker(db, (tx) =>
      tx.outboxEvent.update({ where: { id: event.id }, data: { publishedAt: at("2026-12-02T08:00:05"), attempts: 1 } }),
    );
    // Proces wysyłający nie widzi wpisów, poprawek ani miesięcy
    const rest = await withOutboxWorker(db, async (tx) => [
      await tx.timeEntry.count(),
      await tx.timeCorrection.count(),
      await tx.timesheet.count(),
    ]);
    expect(rest).toEqual([0, 0, 0]);
  });
});
