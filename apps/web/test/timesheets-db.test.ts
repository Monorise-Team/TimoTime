/**
 * K-11 (ADR-0122): miesiąc czasu pracy, poprawki, zatwierdzanie, ponowne otwarcie, zdarzenia dla HiraHR i CSV.
 * Prawdziwy PostgreSQL z RLS i atrapa Core (`createFakeCore`). „Dziś” to 2 grudnia 2026, zamykany jest listopad.
 */
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import { TIMOTIME_PERMISSIONS, type CreateTimeCorrectionInput } from "@timotime/contracts";
import { uuidv7, withEventSync, withOutboxWorker, withTimesheetApproval, withUser } from "@timotime/db";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as myMonthRoute from "@/app/api/v1/time/months/[month]/route";
import type { ApiFailure } from "@/server/api";
import type { Caller } from "@/server/auth";
import { getCompanyCalendarCache } from "@/server/company-calendar";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import {
  CORE_AUDIT_WRITE_SCOPE,
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
} from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createOutboxRunner } from "@/server/outbox";
import { invalidatePermissionCache } from "@/server/permissions";
import type { WorkSchedule } from "@/server/reminders-rules";
import { createTimeCorrection, decideTimeCorrection, withdrawTimeCorrection } from "@/server/time-corrections";
import {
  approveTimesheets,
  exportTeamTimesheets,
  getMyTimesheet,
  getTeamTimesheet,
  listTeamTimesheets,
  reopenTimesheet,
} from "@/server/timesheets";
import { createFakeCoreRemindersFetch, type FakeRemindersOrganizationConfig } from "./helpers/fake-core-reminders";

const API = "http://time.localhost:3300";
const FAKE_CORE_URL = "http://core.timesheets.test";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";
const MONTH = "2026-11";
const NOW = new Date("2026-12-02T08:00:00Z");
const FULL_TIME: WorkSchedule = { 1: 480, 2: 480, 3: 480, 4: 480, 5: 480 };

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let krakowUnitId: string;
let warszawaUnitId: string;
let employeeRoleId: string;
let managerRoleId: string;
let exportRoleId: string;
const organizations = new Map<string, FakeRemindersOrganizationConfig>();
const employeeSchedules = new Map<string, WorkSchedule | null>();
const people: Caller[] = [];

type Scope = { type: "ORGANIZATION" } | { type: "UNIT"; unitId: string };

function addPerson(
  firstName: string,
  lastName: string,
  unitId: string,
  roles: { roleId: string; scope: Scope }[] = [],
) {
  const employee = acme.addEmployee({ firstName, lastName, unitIds: [unitId], products: ["timotime"] });
  acme.assignRole({ accountId: employee.accountId, roleId: employeeRoleId, scope: { type: "ORGANIZATION" } });
  for (const role of roles) acme.assignRole({ accountId: employee.accountId, ...role });
  const caller = {
    organizationId: acme.id,
    accountId: employee.accountId,
    employeeId: employee.employeeId,
    context: { authzRevision: 1 },
    session: null,
    token: null,
  } as unknown as Caller;
  people.push(caller);
  return caller;
}

/** Jan kieruje Krakowem (Anna), Marta zarządza całą firmą, Bartek pracuje w Warszawie. */
function addTeam() {
  return {
    anna: addPerson("Anna", "Nowak", krakowUnitId),
    bartek: addPerson("Bartek", "Zieliński", warszawaUnitId),
    jan: addPerson("Jan", "Kowalski", krakowUnitId, [
      { roleId: managerRoleId, scope: { type: "UNIT", unitId: krakowUnitId } },
    ]),
    marta: addPerson("Marta", "Wójcik", warszawaUnitId, [{ roleId: exportRoleId, scope: { type: "ORGANIZATION" } }]),
  };
}

async function addEntry(person: Caller, startedAt: string, endedAt: string | null, kind: "WORK" | "BREAK" = "WORK") {
  const { organizationId, accountId, employeeId } = person;
  const id = uuidv7();
  await withUser(getDb(), person, (tx) =>
    tx.timeEntry.create({
      data: {
        id,
        organizationId,
        accountId,
        employeeId,
        kind,
        startedAt: new Date(startedAt),
        endedAt: endedAt ? new Date(endedAt) : null,
      },
    }),
  );
  return id;
}

const addition = (startedAt: string, endedAt: string): CreateTimeCorrectionInput => ({
  action: "ADD",
  kind: "WORK",
  startedAt,
  endedAt,
  reason: "Zapomniany wpis",
});

const correct = (person: Caller, input: CreateTimeCorrectionInput) => createTimeCorrection(person, input, { now: NOW });
const approve = (by: Caller, ...persons: Caller[]) =>
  approveTimesheets(by, MONTH, { employeeIds: persons.map((person) => person.employeeId) }, { now: NOW });
const outcomes = async (result: ReturnType<typeof approve>) =>
  (await result).results.map(({ outcome, blockers }) => (blockers.length > 0 ? [outcome, ...blockers] : outcome));

async function failureOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    return `${(error as ApiFailure).status} ${(error as ApiFailure).code}`;
  }
  return "OK";
}

/** Zdarzenia miesiąca, które dotarły do Core, w kolejności wysyłki. */
const publishedMonths = () =>
  fakeCore.publishedEvents().map((event) => ({
    type: event.type,
    resourceId: event.resourceId,
    resourceVersion: event.resourceVersion,
    data: event.data as Record<string, unknown>,
  }));

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "timotime",
        clientId: "timotime-web",
        clientSecret: CLIENT_SECRET,
        scopes: [
          CORE_PERMISSIONS_REGISTER_SCOPE,
          CORE_PERMISSIONS_READ_SCOPE,
          CORE_DIRECTORY_READ_SCOPE,
          CORE_EVENTS_READ_SCOPE,
          CORE_EVENTS_PUBLISH_SCOPE,
          CORE_NOTIFICATIONS_SEND_SCOPE,
          CORE_AUDIT_WRITE_SCOPE,
        ],
      },
    ],
  });
});

beforeEach(() => {
  fakeCore.reset();
  fakeCore.resetEvents();
  fakeCore.resetAuditEntries();
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  delete process.env.TIMOTIME_CORE_JWKS;
  setCoreRetryForTests(false);
  invalidatePermissionCache();
  resetMachineCoreTokenCache();
  getCompanyCalendarCache().invalidate();
  organizations.clear();
  employeeSchedules.clear();
  vi.spyOn(globalThis, "fetch").mockImplementation(
    createFakeCoreRemindersFetch(fakeCore, { organizations, employeeSchedules }),
  );

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("timotime");
  organizations.set(acme.id, { timeZone: "Europe/Warsaw", defaultWorkSchedule: FULL_TIME });
  krakowUnitId = acme.addUnit({ name: "Oddział Kraków", type: "BRANCH" }).id;
  warszawaUnitId = acme.addUnit({ name: "Oddział Warszawa", type: "BRANCH" }).id;
  const keys = TIMOTIME_PERMISSIONS.keys;
  const role = (name: string, ...permissions: (typeof keys)[keyof typeof keys][]) =>
    acme.addRole({ name, product: "timotime", permissions }).id;
  employeeRoleId = role("Pracownik", keys["entries.read_own"], keys["entries.write_own"]);
  managerRoleId = role("Kierownik", keys["entries.read"], keys["entries.approve"]);
  exportRoleId = role("Kadry", keys["entries.read"], keys["entries.approve"], keys["reports.export"]);
});

afterEach(async () => {
  const db = getDb();
  for (const person of people.splice(0)) {
    await withTimesheetApproval(db, person, person.employeeId, (tx) =>
      tx.timesheet.updateMany({
        where: { status: "APPROVED" },
        data: {
          status: "REOPENED",
          resourceVersion: { increment: 1 },
          reopenedByAccountId: person.accountId,
          reopenedAt: NOW,
          reopenReason: "Sprzątanie po teście",
        },
      }),
    );
    await withUser(db, person, (tx) => tx.timeEntry.deleteMany({}));
  }
  await withEventSync(db, acme.id, (tx) => tx.employeeAbsence.deleteMany({}));
  setCoreRetryForTests();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("Miesiąc i poprawki wpisów", () => {
  it("osoba widzi swój miesiąc z normą, świętem i nieobecnością, a przyjęta poprawka zmienia wpisy", async () => {
    const { anna, jan } = addTeam();
    const entryId = await addEntry(anna, "2026-11-02T07:00:00Z", "2026-11-02T16:30:00Z");
    await withEventSync(getDb(), acme.id, (tx) =>
      tx.employeeAbsence.create({
        data: {
          organizationId: acme.id,
          resourceId: uuidv7(),
          employeeId: anna.employeeId,
          startDate: "2026-11-13",
          endDate: "2026-11-15",
          resourceVersion: 1,
        },
      }),
    );

    const added = await correct(anna, addition("2026-11-12T07:00:00Z", "2026-11-12T15:00:00Z"));
    const changed = await correct(anna, {
      action: "CHANGE",
      entryId,
      kind: "WORK",
      startedAt: "2026-11-02T07:00:00Z",
      endedAt: "2026-11-02T15:30:00Z",
      reason: "Zegar chodził za długo",
    });
    expect(changed.original).toMatchObject({ endedAt: "2026-11-02T16:30:00.000Z" });

    const before = await getMyTimesheet(anna, MONTH, { now: NOW });
    expect(before).toMatchObject({
      month: MONTH,
      previousMonth: "2026-10",
      nextMonth: "2026-12",
      state: "OPEN",
      revision: null,
      blockers: ["PENDING_CORRECTIONS"],
      canDecide: false,
      employee: { firstName: "Anna", lastName: "Nowak" },
      // 21 dni od poniedziałku do piątku bez 11 listopada
      totals: { workMinutes: 570, normMinutes: 20 * 480, overtimeMinutes: 90, absentDays: 1 },
    });
    expect(before.corrections.map((item) => item.id)).toEqual([changed.id, added.id]);
    expect(before.days.find((day) => day.date === "2026-11-11")).toMatchObject({ dayOff: true, normMinutes: 0 });

    await decideTimeCorrection(jan, added.id, { decision: "ACCEPT" }, { now: NOW });
    await decideTimeCorrection(jan, changed.id, { decision: "ACCEPT" }, { now: NOW });
    const after = await getTeamTimesheet(jan, MONTH, anna.employeeId, { now: NOW });
    expect(after).toMatchObject({
      blockers: [],
      canDecide: true,
      totals: { workMinutes: 990, overtimeMinutes: 30 },
    });
    expect(after.entries.map((entry) => entry.id)).toEqual([entryId, added.entryId]);
    expect(await failureOf(decideTimeCorrection(jan, added.id, { decision: "ACCEPT" }))).toBe("409 CONFLICT");

    const token = await acme.signUserToken(anna.accountId, { audience: API });
    const response = await myMonthRoute.GET(
      new NextRequest(`${API}/api/v1/time/months/${MONTH}`, {
        headers: { host: "time.localhost:3300", authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ month: MONTH }) },
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: unknown }).data).toMatchObject({ state: "OPEN", totals: after.totals });
  });

  it("odrzuca poprawki nakładające się, z przyszłości, za stare, puste i podwójne", async () => {
    const { anna, bartek } = addTeam();
    const entryId = await addEntry(anna, "2026-11-03T07:00:00Z", "2026-11-03T15:00:00Z");
    const openId = await addEntry(anna, "2026-12-02T07:00:00Z", null);
    const removal: CreateTimeCorrectionInput = { action: "REMOVE", entryId, reason: "Pomyłka" };
    const unchanged = { startedAt: "2026-11-03T07:00:00Z", endedAt: "2026-11-03T15:00:00Z" };

    const overlapping = addition("2026-11-03T14:59:00Z", "2026-11-03T16:00:00Z");
    expect(await failureOf(correct(anna, overlapping))).toBe("409 CONFLICT");
    expect(await failureOf(correct(anna, addition("2026-12-02T07:30:00Z", "2026-12-02T09:00:00Z")))).toBe(
      "422 VALIDATION_FAILED",
    );
    expect(await failureOf(correct(anna, addition("2025-11-30T22:59:00Z", "2025-12-01T07:00:00Z")))).toBe(
      "422 VALIDATION_FAILED",
    );
    expect(
      await failureOf(correct(anna, { action: "CHANGE", entryId, kind: "WORK", ...unchanged, reason: "Bez zmian" })),
    ).toBe("422 VALIDATION_FAILED");
    expect(await failureOf(correct(anna, { ...removal, entryId: openId }))).toBe("409 CONFLICT");
    expect(await failureOf(correct(bartek, removal))).toBe("404 NOT_FOUND");

    const pending = await correct(anna, removal);
    expect(await failureOf(correct(anna, removal))).toBe("409 CONFLICT");
    // Zgłoszone usunięcie zwalnia czas dla nowego wpisu
    await correct(anna, overlapping);
    expect((await withdrawTimeCorrection(anna, pending.id)).status).toBe("WITHDRAWN");
    expect(await failureOf(withdrawTimeCorrection(anna, pending.id))).toBe("409 CONFLICT");
    expect(await failureOf(withdrawTimeCorrection(bartek, pending.id))).toBe("404 NOT_FOUND");
  });

  it("poprawkę rozpatruje tylko osoba z zakresem, nie sama za siebie, a wpis nie może się nałożyć", async () => {
    const { anna, bartek, jan, marta } = addTeam();
    const entryId = await addEntry(anna, "2026-11-03T07:00:00Z", "2026-11-03T15:00:00Z");
    const removal = await correct(anna, { action: "REMOVE", entryId, reason: "Pomyłka" });
    const replacement = await correct(anna, addition("2026-11-03T08:00:00Z", "2026-11-03T16:00:00Z"));
    const own = await correct(jan, addition("2026-11-03T08:00:00Z", "2026-11-03T16:00:00Z"));
    const elsewhere = await correct(bartek, addition("2026-11-03T08:00:00Z", "2026-11-03T16:00:00Z"));
    const accept = (by: Caller, id: string) => decideTimeCorrection(by, id, { decision: "ACCEPT" }, { now: NOW });

    expect(await failureOf(accept(anna, removal.id))).toBe("403 PERMISSION_DENIED");
    expect(await failureOf(accept(jan, own.id))).toBe("403 PERMISSION_DENIED");
    expect(await failureOf(accept(jan, elsewhere.id))).toBe("404 NOT_FOUND");
    // Nowy wpis nakłada się na stary, dopóki nie przyjęto usunięcia
    expect(await failureOf(accept(jan, replacement.id))).toBe("409 CONFLICT");
    await accept(jan, removal.id);
    await accept(jan, replacement.id);
    await accept(marta, own.id);
    const rejected = await decideTimeCorrection(marta, elsewhere.id, { decision: "REJECT", note: "Dzień wolny" });
    expect(rejected).toMatchObject({ status: "REJECTED", decisionNote: "Dzień wolny" });

    expect((await getMyTimesheet(anna, MONTH, { now: NOW })).entries.map((entry) => entry.id)).toEqual([
      replacement.entryId,
    ]);
    expect((await getMyTimesheet(bartek, MONTH, { now: NOW })).entries).toEqual([]);
  });
});

describe("Zatwierdzanie miesiąca", () => {
  it("zatwierdza osoby z zakresu, zamyka wpisy i wysyła dni do Core, a ponowne otwarcie ma powód w dzienniku", async () => {
    const { anna, bartek, jan } = addTeam();
    const entryId = await addEntry(anna, "2026-11-02T07:00:00Z", "2026-11-02T16:00:00Z");
    expect(await outcomes(approve(jan, anna, bartek, jan))).toEqual(["APPROVED", "NOT_ALLOWED", "NOT_ALLOWED"]);
    expect(await outcomes(approve(jan, anna))).toEqual(["ALREADY_APPROVED"]);

    const resourceId = `${anna.employeeId}:${MONTH}`;
    const [event] = publishedMonths();
    expect(event).toMatchObject({
      type: "timotime.timesheet.approved",
      resourceId,
      resourceVersion: 1,
      data: {
        employeeId: anna.employeeId,
        month: MONTH,
        revision: 1,
        totals: { workMinutes: 540, overtimeMinutes: 60 },
      },
    });
    expect(event?.data.days).toHaveLength(30);
    expect(JSON.stringify(event)).not.toContain("Nowak");

    // Zamknięty miesiąc nie zmienia się po zmianie wymiaru pracy ani przez poprawkę
    employeeSchedules.set(anna.employeeId, { 1: 240 });
    const closed = await getMyTimesheet(anna, MONTH, { now: NOW });
    expect(closed).toMatchObject({ state: "APPROVED", revision: 1, blockers: [], totals: { normMinutes: 9600 } });
    expect(await failureOf(correct(anna, { action: "REMOVE", entryId, reason: "Pomyłka" }))).toBe("409 CONFLICT");
    expect(await failureOf(reopenTimesheet(jan, MONTH, bartek.employeeId, { reason: "x" }, { now: NOW }))).toBe(
      "404 NOT_FOUND",
    );

    const reason = "Brakujący wpis z 12 listopada";
    // Bez wpisu w dzienniku firmy miesiąc zostaje zamknięty
    fakeCore.failNext("createProductAuditEntry", { status: 503 });
    await expect(reopenTimesheet(jan, MONTH, anna.employeeId, { reason }, { now: NOW })).rejects.toThrow();
    expect((await getMyTimesheet(anna, MONTH, { now: NOW })).state).toBe("APPROVED");
    const reopened = await reopenTimesheet(jan, MONTH, anna.employeeId, { reason }, { now: NOW });
    expect(reopened).toMatchObject({ state: "REOPENED", revision: 1, reopenReason: reason });
    expect(await failureOf(reopenTimesheet(jan, MONTH, anna.employeeId, { reason }, { now: NOW }))).toBe(
      "409 CONFLICT",
    );
    expect(fakeCore.auditEntries()).toMatchObject([
      { action: "timotime.timesheet.reopened", resourceId, actorAccountId: jan.accountId, metadata: { reason } },
    ]);

    const removal = await correct(anna, { action: "REMOVE", entryId, reason: "Pomyłka" });
    await decideTimeCorrection(jan, removal.id, { decision: "ACCEPT" }, { now: NOW });
    expect(await outcomes(approve(jan, anna))).toEqual(["APPROVED"]);
    const [, reopenedEvent, approvedAgain] = publishedMonths();
    expect(reopenedEvent).toMatchObject({
      type: "timotime.timesheet.reopened",
      resourceVersion: 2,
      data: { employeeId: anna.employeeId, month: MONTH, revision: 1 },
    });
    expect(JSON.stringify(reopenedEvent)).not.toContain(reason);
    expect(approvedAgain).toMatchObject({ resourceVersion: 3, data: { revision: 2, totals: { workMinutes: 0 } } });
    expect(await getMyTimesheet(anna, MONTH, { now: NOW })).toMatchObject({ state: "APPROVED", reopenReason: null });
  });

  it("nie zatwierdza trwającego miesiąca, bez wymiaru, z trwającym wpisem ani z czekającą poprawką", async () => {
    const { anna, bartek, jan, marta } = addTeam();
    employeeSchedules.set(bartek.employeeId, null);
    organizations.set(acme.id, { timeZone: "Europe/Warsaw", defaultWorkSchedule: null });
    for (const person of [anna, jan, marta]) employeeSchedules.set(person.employeeId, FULL_TIME);
    await addEntry(anna, "2026-11-30T21:00:00Z", null);
    await correct(jan, addition("2026-11-12T07:00:00Z", "2026-11-12T15:00:00Z"));

    expect(await outcomes(approve(marta, anna, bartek, jan))).toEqual([
      ["BLOCKED", "OPEN_ENTRY"],
      ["BLOCKED", "NO_WORK_SCHEDULE"],
      ["BLOCKED", "PENDING_CORRECTIONS"],
    ]);
    // Miesiąc kończy się o północy w strefie firmy, czyli o 23:00 UTC
    const lastMinute = { now: new Date("2026-11-30T22:59:00Z") };
    const early = await approveTimesheets(marta, MONTH, { employeeIds: [marta.employeeId] }, lastMinute);
    expect(early.results[0]?.blockers).toEqual(["MONTH_NOT_ENDED"]);
    expect(await getMyTimesheet(marta, MONTH, lastMinute)).toMatchObject({ state: "IN_PROGRESS", nextMonth: null });
    expect(await failureOf(getMyTimesheet(marta, "2026-12", lastMinute))).toBe("422 VALIDATION_FAILED");
    // Osoba z zakresem całej firmy zatwierdza też własny miesiąc
    expect(await outcomes(approve(marta, marta))).toEqual(["APPROVED"]);
    expect(publishedMonths()).toHaveLength(1);
  });

  it("przy awarii Core miesiąc jest zatwierdzony, a zdarzenia dochodzą później po kolei", async () => {
    const { anna, jan } = addTeam();
    await addEntry(anna, "2026-11-02T07:00:00Z", "2026-11-02T15:00:00Z");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeCore.failNext("publishProductEvents", { networkError: true });

    expect(await outcomes(approve(jan, anna))).toEqual(["APPROVED"]);
    // Core już działa, ale otwarcie (wersja 2) nie wyprzedza zatwierdzenia (wersja 1), które czeka na ponowienie
    await reopenTimesheet(jan, MONTH, anna.employeeId, { reason: "Zły dzień" }, { now: NOW });
    expect(publishedMonths()).toEqual([]);

    // Minęły odstępy ponowień
    const later = () => new Date(Date.now() + 10 * 60_000);
    const summary = await createOutboxRunner({ organizationId: acme.id, now: later }).runOnce();
    expect(summary).toMatchObject({ published: 2, failed: [] });
    expect(publishedMonths().map((event) => event.resourceVersion)).toEqual([1, 2]);
    const left = await withOutboxWorker(getDb(), (tx) =>
      tx.outboxEvent.count({ where: { organizationId: acme.id, publishedAt: null } }),
    );
    expect(left).toBe(0);
  });

  it("nie zgaduje strefy firmy, gdy Core nie odpowiada", async () => {
    const { anna, jan } = addTeam();
    await addEntry(anna, "2026-11-02T07:00:00Z", "2026-11-02T15:00:00Z");
    await listTeamTimesheets(jan, MONTH, { now: NOW });
    const fetchMock = vi.mocked(globalThis.fetch);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input instanceof Request ? input.url : input).includes("/directory/organization")
        ? new Response("{}", { status: 503 })
        : original(input, init),
    );
    await expect(approve(jan, anna)).rejects.toThrow();
    expect(publishedMonths()).toEqual([]);
  });
});

describe("Miesiąc zespołu i pliki raportu", () => {
  it("lista obejmuje zakres kierownika, a XLSX, PDF i CSV wymagają eksportu i trafiają do dziennika bez nazwisk", async () => {
    const { anna, jan, marta } = addTeam();
    await addEntry(anna, "2026-11-07T08:00:00Z", "2026-11-07T10:00:00Z");
    await approve(jan, anna);

    const krakow = await listTeamTimesheets(jan, MONTH, { now: NOW });
    expect(krakow.ended).toBe(true);
    expect(krakow.persons.map((person) => [person.employee.lastName, person.state, person.canDecide])).toEqual([
      ["Kowalski", "OPEN", false],
      ["Nowak", "APPROVED", true],
    ]);
    expect(krakow.persons[1]?.totals).toMatchObject({ workMinutes: 120, dayOffWorkMinutes: 120, overtimeMinutes: 0 });
    expect(krakow.persons[0]).not.toHaveProperty("days");
    expect((await listTeamTimesheets(marta, MONTH, { now: NOW })).persons).toHaveLength(4);
    expect(await failureOf(listTeamTimesheets(anna, MONTH, { now: NOW }))).toBe("403 PERMISSION_DENIED");
    expect(await failureOf(exportTeamTimesheets(jan, MONTH, { rows: "SUMMARY" }))).toBe("403 PERMISSION_DENIED");
    expect(await failureOf(exportTeamTimesheets(jan, MONTH, { rows: "SUMMARY" }, { format: "xlsx" }))).toBe(
      "403 PERMISSION_DENIED",
    );
    expect(await failureOf(exportTeamTimesheets(jan, MONTH, { rows: "SUMMARY" }, { format: "pdf" }))).toBe(
      "403 PERMISSION_DENIED",
    );

    const summary = await exportTeamTimesheets(marta, MONTH, { rows: "SUMMARY" }, { now: NOW });
    expect(summary.headers.get("content-disposition")).toContain("czas-pracy-2026-11.csv");
    expect(await summary.text()).toContain("Nowak;Anna;2026-11;zatwierdzony;120;9600;0;0;120;0\r\n");
    const days = await exportTeamTimesheets(marta, MONTH, { rows: "DAYS" }, { now: NOW });
    expect(await days.text()).toContain("Nowak;Anna;2026-11-07;zatwierdzony;120;0;0;0;tak;\r\n");

    const xlsx = await exportTeamTimesheets(marta, MONTH, { rows: "SUMMARY" }, { now: NOW, format: "xlsx" });
    expect(xlsx.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(xlsx.headers.get("content-disposition")).toContain("czas-pracy-2026-11.xlsx");
    expect(xlsx.headers.get("cache-control")).toBe("no-store");
    expect(xlsx.headers.get("x-content-type-options")).toBe("nosniff");
    expect([...new Uint8Array(await xlsx.arrayBuffer()).slice(0, 2)]).toEqual([0x50, 0x4b]);

    const pdf = await exportTeamTimesheets(marta, MONTH, { rows: "DAYS" }, { now: NOW, format: "pdf" });
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toContain("czas-pracy-2026-11-dni.pdf");
    expect(pdf.headers.get("cache-control")).toBe("no-store");
    expect(pdf.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new TextDecoder("ascii").decode(new Uint8Array(await pdf.arrayBuffer()).slice(0, 5))).toBe("%PDF-");

    const entries = fakeCore.auditEntries();
    expect(entries).toMatchObject([
      {
        action: "timotime.timesheet.exported",
        resourceId: MONTH,
        metadata: { rows: "SUMMARY", format: "csv", persons: 4 },
      },
      {
        action: "timotime.timesheet.exported",
        resourceId: MONTH,
        metadata: { rows: "DAYS", format: "csv", persons: 4 },
      },
      {
        action: "timotime.timesheet.exported",
        resourceId: MONTH,
        metadata: { rows: "SUMMARY", format: "xlsx", persons: 4 },
      },
      {
        action: "timotime.timesheet.exported",
        resourceId: MONTH,
        metadata: { rows: "DAYS", format: "pdf", persons: 4 },
      },
    ]);
    expect(JSON.stringify(entries)).not.toContain("Nowak");
  });
});
