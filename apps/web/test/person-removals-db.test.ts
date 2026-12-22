/**
 * K-26 (ADR-0120): usunięcie danych osoby po zdarzeniu z Core, ewidencja czasu pracy do końca okresu przechowywania
 * i potwierdzenie w Core. Prawdziwy PostgreSQL z RLS i atrapa Core. Jan pracował ostatnio w listopadzie 2026.
 */
import {
  hirahrAbsenceApproved,
  kivotasksEmployeeDayResourceId,
  kivotasksTimeLogDailyTotalChanged,
  uuidv7,
} from "@monorise-team/events";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import {
  applyPersonRemovalScope,
  withCorrectionDecision,
  withEventSync,
  withTeamScope,
  withTimesheetApproval,
  withUser,
  type Tx,
} from "@timotime/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getMachineCoreClient, resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES } from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventConsumer } from "@/server/event-feed";
import { createPersonRemovalStore, createTimoTimePersonRemovals } from "@/server/person-removals";

const FAKE_CORE_URL = "http://core.person-removals.test";
const CLIENT = { clientId: "timotime-web", clientSecret: "sekret-klienta-tylko-do-testow" };
const at = (value: string) => new Date(`${value}Z`);

interface Person {
  organizationId: string;
  accountId: string;
  employeeId: string;
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let anna: Person;
let jan: Person;

const addPerson = (firstName: string, lastName: string): Person => {
  const { accountId, employeeId } = acme.addEmployee({ firstName, lastName, products: ["timotime"] });
  return { organizationId: acme.id, accountId, employeeId };
};

/** Dwa wpisy z notatkami (jeden trwa), zatwierdzony i otwarty ponownie listopad, poprawka, nieobecność, e-mail i sesja. */
async function addRecords(person: Person) {
  const db = getDb();
  const owner = { organizationId: person.organizationId, accountId: person.accountId, employeeId: person.employeeId };
  const entryId = uuidv7();
  const correctionId = uuidv7();
  await withUser(db, person, async (tx) => {
    await tx.timeEntry.create({
      data: {
        ...owner,
        id: entryId,
        kind: "WORK",
        startedAt: at("2026-11-27T07:00:00"),
        endedAt: at("2026-11-27T15:00:00"),
        note: "Wizyta u lekarza po pracy",
      },
    });
    await tx.timeEntry.create({
      data: { ...owner, id: uuidv7(), kind: "WORK", startedAt: at("2026-12-01T07:00:00"), endedAt: null },
    });
    await tx.timeCorrection.create({
      data: {
        ...owner,
        id: correctionId,
        action: "ADD",
        entryId: uuidv7(),
        kind: "WORK",
        startedAt: at("2026-11-12T07:00:00"),
        endedAt: at("2026-11-12T15:00:00"),
        note: "Praca z domu",
        reason: "Dziecko było chore",
      },
    });
    await tx.reportEmailSubscription.create({
      data: { organizationId: person.organizationId, accountId: person.accountId, frequency: "WEEKLY", weekday: 1 },
    });
  });
  await withCorrectionDecision(db, anna, { correctionId, employeeId: person.employeeId }, (tx) =>
    tx.timeCorrection.update({
      where: { id: correctionId },
      data: {
        status: "REJECTED",
        decidedByAccountId: anna.accountId,
        decidedAt: at("2026-12-01T09:00:00"),
        decisionNote: "Zwolnienie już jest w HiraHR",
      },
    }),
  );
  await withTimesheetApproval(db, anna, person.employeeId, async (tx) => {
    await tx.timesheet.create({
      data: {
        ...owner,
        month: "2026-11",
        timeZone: "Europe/Warsaw",
        periodStart: at("2026-10-31T23:00:00"),
        periodEnd: at("2026-11-30T23:00:00"),
        status: "APPROVED",
        revision: 1,
        resourceVersion: 1,
        days: [],
        totals: {},
        approvedByAccountId: anna.accountId,
        approvedAt: at("2026-12-02T08:00:00"),
      },
    });
  });
  await withEventSync(db, person.organizationId, async (tx) => {
    await tx.employeeAbsence.create({
      data: {
        organizationId: person.organizationId,
        resourceId: uuidv7(),
        employeeId: person.employeeId,
        startDate: "2026-11-13",
        endDate: "2026-11-13",
        resourceVersion: 1,
      },
    });
    await tx.taskTimeDailyTotal.create({
      data: {
        organizationId: person.organizationId,
        employeeId: person.employeeId,
        workDate: "2026-11-27",
        minutes: 300,
        resourceVersion: 1,
      },
    });
  });
  await db.session.create({
    data: {
      id: uuidv7(),
      accountId: person.accountId,
      organizationId: person.organizationId,
      expiresAt: at("2027-01-01T00:00:00"),
      data: "zaszyfrowane",
    },
  });
}

/** Wszystko, co TimoTime ma o osobie, widziane oczami całej firmy i samej osoby. */
async function recordsOf(person: Person) {
  const where = { employeeId: person.employeeId };
  const team = await withTeamScope(getDb(), anna, { type: "ALL" }, async (tx) => ({
    entries: await tx.timeEntry.findMany({ where, select: { note: true, startedAt: true } }),
    corrections: await tx.timeCorrection.findMany({
      where,
      select: { note: true, reason: true, decisionNote: true, status: true },
    }),
    months: await tx.timesheet.findMany({ where, select: { month: true, status: true, reopenReason: true } }),
    absences: await tx.employeeAbsence.count({ where }),
    taskDays: await tx.taskTimeDailyTotal.count({ where }),
  }));
  return {
    ...team,
    emails: await withUser(getDb(), person, (tx) => tx.reportEmailSubscription.count()),
    sessions: await getDb().session.count({ where: { accountId: person.accountId } }),
  };
}

const NOTHING = { entries: [], corrections: [], months: [], absences: 0, taskDays: 0, emails: 0, sessions: 0 };

/** Core usuwa dane osoby, a TimoTime odbiera zdarzenie z kanału. */
async function removeInCore(person: Person) {
  const request = fakeCore.anonymizeEmployee(acme.id, person.employeeId);
  const page = await getMachineCoreClient().listProductEvents({ path: { productKey: "timotime" }, query: {} });
  const event = page.items.find(
    (item) => item.type === "organization.employee.anonymized" && item.resourceId === person.employeeId,
  );
  if (!event) throw new Error("Atrapa Core nie wysłała zdarzenia");
  const consumer = createCoreEventConsumer(getDb());
  await consumer.handle(event);
  return { request, repeat: () => consumer.handle(event) };
}

const removals = (now: string) => createTimoTimePersonRemovals({ now: () => at(now).getTime() });

/** Jedna transakcja usuwania danych, jak w produkcji, ale z dowolnym zapytaniem. */
const asRemoval = (person: Person, work: (tx: Tx) => Promise<unknown>) =>
  getDb().$transaction(async (tx) => {
    await applyPersonRemovalScope(tx, person.organizationId, person.employeeId);
    return work(tx);
  });

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    now: () => at("2026-12-22T10:00:00"),
    products: [
      { key: "timotime", ...CLIENT, scopes: [...CORE_MACHINE_SCOPES.split(" "), CORE_DATA_REQUESTS_WRITE_SCOPE] },
    ],
  });
});

beforeEach(() => {
  fakeCore.reset();
  fakeCore.resetEvents();
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  setCoreRetryForTests(false);
  resetMachineCoreTokenCache();
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch);
  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("timotime");
  anna = addPerson("Anna", "Nowak");
  jan = addPerson("Jan", "Kowalski");
});

afterEach(async () => {
  // Sprzątanie tą samą drogą: Anna też znika, a termin przechowywania mija
  await removeInCore(anna);
  await removals("2050-01-01T10:00:00").runOnce();
  setCoreRetryForTests();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("Usunięcie danych osoby", () => {
  it("od razu usuwa teksty i dane bez obowiązku, a godziny pracy trzyma do końca 2036 roku", async () => {
    await addRecords(jan);
    await addRecords(anna);
    const annaBefore = await recordsOf(anna);

    const { request, repeat } = await removeInCore(jan);
    await repeat();

    expect(await recordsOf(jan)).toEqual({
      entries: [{ note: null, startedAt: at("2026-11-27T07:00:00") }],
      corrections: [{ note: null, reason: "Treść usunięta", decisionNote: null, status: "REJECTED" }],
      months: [{ month: "2026-11", status: "APPROVED", reopenReason: null }],
      absences: 1,
      taskDays: 0,
      emails: 0,
      sessions: 0,
    });
    expect(await recordsOf(anna)).toEqual(annaBefore);

    await removals("2026-12-22T10:00:00").runOnce();
    const timotime = () => fakeCore.dataRequests(acme.id).find(({ id }) => id === request.id)?.products[0];
    expect(timotime()).toMatchObject({ retention: { reason: "WORKING_TIME_RECORDS", until: "2036-12-31" } });

    // Ostatni dzień przechowywania: ewidencja jeszcze jest. Dzień później znika, a Core dostaje nowy wynik.
    await removals("2036-12-31T10:00:00").runOnce();
    expect((await recordsOf(jan)).entries).toHaveLength(1);
    await removals("2037-01-01T10:00:00").runOnce();
    expect(await recordsOf(jan)).toEqual(NOTHING);
    expect(timotime()).toMatchObject({ retention: null });
    expect(await recordsOf(anna)).toEqual(annaBefore);
  });

  it("osoba bez czasu pracy znika od razu, a spóźnione zdarzenia nie przywracają jej danych", async () => {
    const absence = (resourceId: string) => ({
      organizationId: acme.id,
      resourceId,
      employeeId: jan.employeeId,
      startDate: "2026-11-13",
      endDate: "2026-11-13",
      resourceVersion: 1,
    });
    await withEventSync(getDb(), acme.id, (tx) => tx.employeeAbsence.create({ data: absence(uuidv7()) }));
    const { request } = await removeInCore(jan);
    expect(await recordsOf(jan)).toEqual(NOTHING);

    const consumer = createCoreEventConsumer(getDb());
    const envelope = { organizationId: acme.id, resourceVersion: 1 };
    await consumer.handle(
      hirahrAbsenceApproved.create({
        ...envelope,
        source: "hirahr",
        resourceType: "absence",
        resourceId: uuidv7(),
        data: { employeeId: jan.employeeId, startDate: "2026-11-13", endDate: "2026-11-13" },
      }),
    );
    await consumer.handle(
      kivotasksTimeLogDailyTotalChanged.create({
        ...envelope,
        source: "kivotasks",
        resourceType: "employee_day",
        resourceId: kivotasksEmployeeDayResourceId(jan.employeeId, "2026-11-27"),
        data: { employeeId: jan.employeeId, date: "2026-11-27", minutes: 60 },
      }),
    );
    expect(await recordsOf(jan)).toEqual(NOTHING);

    await removals("2026-12-22T10:00:00").runOnce();
    expect(fakeCore.dataRequests(acme.id).find(({ id }) => id === request.id)?.products[0]).toMatchObject({
      retention: null,
    });
    const waiting = await createPersonRemovalStore(getDb()).listUnconfirmed();
    expect(waiting.some(({ requestId }) => requestId === request.id)).toBe(false);
  });
});

describe("Baza chroni ewidencję podczas usuwania danych", () => {
  it("nie zmienia godzin, nie usuwa ewidencji przed terminem i nie działa bez zlecenia", async () => {
    await addRecords(jan);
    await addRecords(anna);
    const entriesOf = (person: Person) => ({ employeeId: person.employeeId, endedAt: { not: null } });

    // Bez zlecenia ustawienie transakcji nic nie daje
    await asRemoval(jan, async (tx) => {
      expect(await tx.timeEntry.count({ where: entriesOf(jan) })).toBe(0);
      expect((await tx.timesheet.deleteMany({ where: { employeeId: jan.employeeId } })).count).toBe(0);
    });

    await removeInCore(jan);
    await asRemoval(jan, async (tx) => {
      expect((await tx.timeEntry.deleteMany({ where: entriesOf(jan) })).count).toBe(0);
      expect((await tx.timesheet.deleteMany({})).count).toBe(0);
      expect((await tx.timeCorrection.deleteMany({})).count).toBe(0);
      expect(await tx.timeEntry.count({ where: entriesOf(anna) })).toBe(0);
    });
    await expect(
      asRemoval(jan, (tx) =>
        tx.timeEntry.updateMany({ where: entriesOf(jan), data: { endedAt: at("2026-11-27T12:00:00") } }),
      ),
    ).rejects.toThrow("zmienia w ewidencji tylko tekst");
    await expect(asRemoval(jan, (tx) => tx.timesheet.updateMany({ data: { status: "REOPENED" } }))).rejects.toThrow(
      "zmienia w ewidencji tylko tekst",
    );
  });
});
