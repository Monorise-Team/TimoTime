/**
 * K-26 (ADR-0120): usunięcie danych firmy z TimoTime po końcu umowy. Prawdziwy PostgreSQL z RLS i atrapa Core.
 */
import {
  hirahrAbsenceApproved,
  kivotasksEmployeeDayResourceId,
  kivotasksTimeLogDailyTotalChanged,
  uuidv7,
} from "@monorise-team/events";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import {
  isCompanyRemoved,
  markCompanyRemoved,
  Prisma,
  withCompanyRemoval,
  withEventSync,
  withOutboxWorker,
  withTeamScope,
  withTimesheetApproval,
  withUser,
  type Tx,
} from "@timotime/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getMachineCoreClient, resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES } from "@/server/core-machine";
import { createTimoTimeDataDeletions, DELETED_MODELS, deleteCompanyData, KEPT_MODELS } from "@/server/data-deletions";
import { getDb } from "@/server/db";
import { createCoreEventConsumer } from "@/server/event-feed";

const FAKE_CORE_URL = "http://core.data-deletions.test";
const CLIENT = { clientId: "timotime-web", clientSecret: "sekret-klienta-tylko-do-testow" };
const at = (value: string) => new Date(`${value}Z`);

interface Person {
  organizationId: string;
  accountId: string;
  employeeId: string;
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let beta: FakeOrganizationBuilder;
let anna: Person;
let ola: Person;

const addPerson = (organization: FakeOrganizationBuilder, firstName: string, lastName: string): Person => {
  const { accountId, employeeId } = organization.addEmployee({ firstName, lastName, products: ["timotime"] });
  return { organizationId: organization.id, accountId, employeeId };
};

/** Po jednym wierszu w każdej tabeli z danymi firmy. Listopad jest zatwierdzony, więc wpisu nie da się zwykle usunąć. */
async function addRecords(person: Person): Promise<void> {
  const db = getDb();
  const { organizationId, accountId, employeeId } = person;
  await withUser(db, person, async (tx) => {
    await tx.timeEntry.create({
      data: {
        ...person,
        id: uuidv7(),
        kind: "WORK",
        startedAt: at("2026-11-27T07:00:00"),
        endedAt: at("2026-11-27T15:00:00"),
      },
    });
    await tx.timeCorrection.create({
      data: {
        ...person,
        id: uuidv7(),
        action: "ADD",
        entryId: uuidv7(),
        kind: "WORK",
        startedAt: at("2026-11-12T07:00:00"),
        endedAt: at("2026-11-12T15:00:00"),
        reason: "Brakujący dzień",
      },
    });
    await tx.reportEmailSubscription.create({ data: { organizationId, accountId, frequency: "WEEKLY", weekday: 1 } });
  });
  await withTimesheetApproval(db, person, employeeId, async (tx) => {
    await tx.timesheet.create({
      data: {
        ...person,
        month: "2026-11",
        timeZone: "Europe/Warsaw",
        periodStart: at("2026-10-31T23:00:00"),
        periodEnd: at("2026-11-30T23:00:00"),
        status: "APPROVED",
        revision: 1,
        resourceVersion: 1,
        days: [],
        totals: {},
        approvedByAccountId: accountId,
        approvedAt: at("2026-12-02T08:00:00"),
      },
    });
    await tx.outboxEvent.create({
      data: {
        id: uuidv7(),
        organizationId,
        type: "timotime.timesheet.approved",
        version: 1,
        resourceType: "timesheet",
        resourceId: `${employeeId}:2026-11`,
        resourceVersion: 1,
        payload: {},
        occurredAt: at("2026-12-02T08:00:00"),
        // Wysłane, żeby nie podjęły go testy skrzynki nadawczej
        publishedAt: at("2026-12-02T08:00:01"),
      },
    });
  });
  await withEventSync(db, organizationId, async (tx) => {
    await tx.employeeAbsence.create({
      data: {
        organizationId,
        resourceId: uuidv7(),
        employeeId,
        startDate: "2026-11-13",
        endDate: "2026-11-13",
        resourceVersion: 1,
      },
    });
    await tx.taskTimeDailyTotal.create({
      data: { organizationId, employeeId, workDate: "2026-11-27", minutes: 300, resourceVersion: 1 },
    });
  });
  await db.session.create({
    data: { id: uuidv7(), accountId, organizationId, expiresAt: at("2027-01-01T00:00:00"), data: "zaszyfrowane" },
  });
  await db.personRemoval.create({
    data: {
      requestId: uuidv7(),
      organizationId,
      employeeId: uuidv7(),
      confirmedAt: at("2026-12-22T10:00:00"),
    },
  });
}

/** Liczba wierszy firmy w każdej tabeli bazy z kolumną `organization_id`, widziana w trybie podanym w `run`. */
async function countRows(
  organizationId: string,
  run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
): Promise<Record<string, number>> {
  const tables = await getDb().$queryRaw<{ schema: string; name: string }[]>`
    SELECT c.table_schema AS "schema", c.table_name AS "name"
    FROM information_schema.columns c
    WHERE c.column_name = 'organization_id' AND c.table_schema IN ('public', 'auth')
    ORDER BY c.table_name`;
  return run(async (tx) => {
    const counts: Record<string, number> = {};
    for (const { schema, name } of tables) {
      const [row] = await tx.$queryRawUnsafe<{ count: number }[]>(
        `SELECT count(*)::int AS "count" FROM "${schema}"."${name}" WHERE "organization_id" = $1::uuid`,
        organizationId,
      );
      counts[name] = row!.count;
    }
    return counts;
  });
}

const removedCompanyRows = (organizationId: string) =>
  countRows(organizationId, (fn) => withCompanyRemoval(getDb(), organizationId, fn));

/** Wiersze firmy Beta widziane przez zespół i samą Olę. */
async function betaRows() {
  const team = await withTeamScope(getDb(), ola, { type: "ALL" }, async (tx) => ({
    entries: await tx.timeEntry.count(),
    corrections: await tx.timeCorrection.count(),
    months: await tx.timesheet.count(),
    absences: await tx.employeeAbsence.count(),
    taskDays: await tx.taskTimeDailyTotal.count(),
  }));
  return {
    ...team,
    events: await withOutboxWorker(getDb(), (tx) => tx.outboxEvent.count({ where: { organizationId: beta.id } })),
    emails: await withUser(getDb(), ola, (tx) => tx.reportEmailSubscription.count()),
    sessions: await getDb().session.count({ where: { organizationId: beta.id } }),
    removals: await getDb().personRemoval.count({ where: { organizationId: beta.id } }),
  };
}

describe("usunięcie danych firmy", () => {
  beforeAll(async () => {
    setCoreRetryForTests(false);
    fakeCore = await createFakeCore({
      issuer: FAKE_CORE_URL,
      coreApiUrl: FAKE_CORE_URL,
      products: [
        { key: "timotime", ...CLIENT, scopes: [...CORE_MACHINE_SCOPES.split(" "), CORE_DATA_REQUESTS_WRITE_SCOPE] },
      ],
    });
  });

  beforeEach(async () => {
    fakeCore.reset();
    vi.stubEnv("CORE_AUTH_URL", FAKE_CORE_URL);
    vi.stubEnv("CORE_API_URL", FAKE_CORE_URL);
    vi.stubGlobal("fetch", fakeCore.fetch);
    resetMachineCoreTokenCache();
    acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
    acme.grantEntitlement("timotime");
    beta = fakeCore.organization({ name: "Beta", domain: "beta.test" });
    beta.grantEntitlement("timotime");
    anna = addPerson(acme, "Anna", "Nowak");
    ola = addPerson(beta, "Ola", "Obca");
    await addRecords(anna);
    await addRecords(ola);
  });

  afterEach(async () => {
    for (const { id } of [acme, beta]) {
      await deleteCompanyData(getDb(), { organizationId: id, requestId: uuidv7() });
    }
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  afterAll(() => setCoreRetryForTests());

  it("usuwa wszystko, co TimoTime ma o firmie, i potwierdza to w Core, a dane innej firmy zostawia", async () => {
    const before = await betaRows();
    expect(Object.values(before).every((count) => count === 1)).toBe(true);
    const { id } = fakeCore.requestDataDeletion(acme.id);

    await createTimoTimeDataDeletions().runOnce();

    const { company_removals: markers, ...rows } = await removedCompanyRows(acme.id);
    expect(markers).toBe(1);
    expect(Object.keys(rows)).toHaveLength(DELETED_MODELS.length);
    expect(rows).toEqual(Object.fromEntries(Object.keys(rows).map((name) => [name, 0])));
    expect(fakeCore.dataRequests(acme.id)).toMatchObject([
      { id, products: [{ product: "timotime", status: "COMPLETED", retention: null }] },
    ]);
    expect(await betaRows()).toEqual(before);
  });

  it("powtórzone zlecenie kończy się powodzeniem, a spóźnione zdarzenia niczego nie odtwarzają", async () => {
    await deleteCompanyData(getDb(), { organizationId: acme.id, requestId: uuidv7() });
    await deleteCompanyData(getDb(), { organizationId: acme.id, requestId: uuidv7() });

    const envelope = { organizationId: acme.id, resourceVersion: 5, occurredAt: at("2026-12-20T10:00:00") };
    const consumer = createCoreEventConsumer(getDb());
    const late = [
      hirahrAbsenceApproved.create({
        ...envelope,
        source: "hirahr",
        resourceType: "absence",
        resourceId: uuidv7(),
        data: { employeeId: anna.employeeId, startDate: "2026-12-28", endDate: "2026-12-29" },
      }),
      kivotasksTimeLogDailyTotalChanged.create({
        ...envelope,
        source: "kivotasks",
        resourceType: "employee_day",
        resourceId: kivotasksEmployeeDayResourceId(anna.employeeId, "2026-12-20"),
        data: { employeeId: anna.employeeId, date: "2026-12-20", minutes: 60 },
      }),
    ];
    for (const event of late) expect(await consumer.handle(event)).toBe("processed");
    fakeCore.anonymizeEmployee(acme.id, anna.employeeId);
    const page = await getMachineCoreClient().listProductEvents({ path: { productKey: "timotime" }, query: {} });
    for (const event of page.items) await consumer.handle(event);

    const { company_removals: _marker, ...rows } = await removedCompanyRows(acme.id);
    expect(Object.values(rows).every((count) => count === 0)).toBe(true);
  });

  it("czeka na zapis zdarzenia, które już trwa", async () => {
    let finishEvent = () => {};
    const eventPaused = new Promise<void>((resolve) => (finishEvent = resolve));
    let eventStarted = () => {};
    const started = new Promise<void>((resolve) => (eventStarted = resolve));
    const event = getDb().$transaction(async (tx) => {
      expect(await isCompanyRemoved(tx, acme.id)).toBe(false);
      eventStarted();
      await eventPaused;
    });
    await started;
    let marked = false;
    const marking = markCompanyRemoved(getDb(), { organizationId: acme.id, requestId: uuidv7() }).then(() => {
      marked = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(marked).toBe(false);
    finishEvent();
    await Promise.all([event, marking]);
    expect(await getDb().$transaction((tx) => isCompanyRemoved(tx, acme.id))).toBe(true);
  });

  it("baza nie usuwa danych firmy bez zlecenia ani danych innej firmy", async () => {
    // Bez wpisu w company_removals tryb usuwania niczego nie widzi
    const { person_removals: _removals, sessions: _sessions, ...hidden } = await removedCompanyRows(acme.id);
    expect(Object.values(hidden).every((count) => count === 0)).toBe(true);
    expect(await withCompanyRemoval(getDb(), acme.id, (tx) => tx.timeEntry.deleteMany())).toEqual({ count: 0 });
    await expect(
      withCompanyRemoval(getDb(), acme.id, (tx) => tx.personRemoval.deleteMany({ where: { organizationId: acme.id } })),
    ).rejects.toThrow(/znika tylko razem z firmą/);

    await markCompanyRemoved(getDb(), { organizationId: acme.id, requestId: uuidv7() });
    const before = await betaRows();
    await withCompanyRemoval(getDb(), acme.id, async (tx) => {
      expect(await tx.timesheet.deleteMany({ where: { organizationId: beta.id } })).toEqual({ count: 0 });
      // Tryb usuwania niczego nie zmienia
      expect(await tx.timeEntry.updateMany({ data: { note: "zmiana" } })).toEqual({ count: 0 });
    });
    expect(await betaRows()).toEqual(before);
    // Zwykły zapis i odczyt firmy z wpisem nie zyskują nowych praw
    expect(await withUser(getDb(), anna, (tx) => tx.outboxEvent.deleteMany())).toEqual({ count: 0 });
  });

  it("zna każdą tabelę, a każda tabela z RLS pozwala na usunięcie firmy", async () => {
    expect([...DELETED_MODELS, ...Object.keys(KEPT_MODELS)].sort()).toEqual(Object.keys(Prisma.ModelName).sort());
    const unprotected = await getDb().$queryRaw<{ name: string }[]>`
      SELECT c.relname AS "name" FROM pg_class c
      WHERE c.relrowsecurity
        AND (SELECT count(*) FROM pg_policy p
             WHERE p.polrelid = c.oid AND p.polname IN ('company_removal_select', 'company_removal_delete')) <> 2`;
    expect(unprotected).toEqual([]);
  });
});
