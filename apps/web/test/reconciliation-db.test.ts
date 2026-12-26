/**
 * K-10 (ADR-0115): dzienne sumy czasu na zadaniach z KivoTasks, „Mój czas”, raport „Obecność a czas na zadaniach”,
 * plik CSV z wpisem w dzienniku Core oraz e-maile z linkiem do raportu. Prawdziwy PostgreSQL z RLS i atrapa Core
 * (`createFakeCore`), bez kanału zdarzeń z kursorem (zdarzenia trafiają prosto do odbiorcy).
 */
import { kivotasksEmployeeDayResourceId, kivotasksTimeLogDailyTotalChanged } from "@monorise-team/events";
import {
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { TIMOTIME_PERMISSIONS } from "@timotime/contracts";
import { uuidv7, withEventSync, withUser, type Actor } from "@timotime/db";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as reportEmailRoute from "@/app/api/v1/me/report-email/route";
import * as csvRoute from "@/app/api/v1/reports/reconciliation/csv/route";
import * as pdfRoute from "@/app/api/v1/reports/reconciliation/pdf/route";
import * as reconciliationRoute from "@/app/api/v1/reports/reconciliation/route";
import * as xlsxRoute from "@/app/api/v1/reports/reconciliation/xlsx/route";
import * as taskTimeRoute from "@/app/api/v1/time/task-time/route";
import type { Caller } from "@/server/auth";
import { resetMachineCoreTokenCache } from "@/server/core";
import {
  CORE_AUDIT_WRITE_SCOPE,
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
} from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventConsumer, type EventFeedDb } from "@/server/event-feed";
import { invalidatePermissionCache } from "@/server/permissions";
import { runReportEmailsOnce } from "@/server/report-email";
import { organizationHasTaskTime } from "@/server/task-time";

const API = "http://time.localhost:3300";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.reconciliation.test";
const APP_URL = "http://timo-time.localhost:3300";
const CLIENT_ID = "timotime-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";
const WEEK = "2026-W45"; // poniedziałek 2.11 – niedziela 8.11.2026, CET (UTC+1)

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let krakowUnitId: string;
let warszawaUnitId: string;
let employeeRoleId: string;
let reportRoleId: string;
let reportExportRoleId: string;

const trackedActors: Actor[] = [];
const trackedOrgIds = new Set<string>();
const trackedEventIds = new Set<string>();

function call<P>(
  handler: (request: NextRequest, context: { params: Promise<P> }) => Promise<Response>,
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {},
) {
  const headers: Record<string, string> = { host: "time.localhost:3300" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  const request = new NextRequest(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return handler(request, { params: Promise.resolve({} as P) });
}

async function callJson<P>(
  handler: (request: NextRequest, context: { params: Promise<P> }) => Promise<Response>,
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {},
) {
  const response = await call(handler, path, init);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy odpowiedzi API swobodnie
  const body = response.status === 204 ? null : ((await response.json()) as { data: any; error: any });
  return { status: response.status, body };
}

interface Person {
  employee: CreatedEmployeeWithAccount;
  token: string;
  actor: Actor;
}

async function addPerson(
  firstName: string,
  lastName: string,
  unitId: string,
  roles: { roleId: string; scope: { type: "ORGANIZATION" } | { type: "UNIT"; unitId: string } }[],
): Promise<Person> {
  const employee = acme.addEmployee({ firstName, lastName, unitIds: [unitId], products: ["timotime"] });
  for (const role of roles) acme.assignRole({ accountId: employee.accountId, roleId: role.roleId, scope: role.scope });
  const token = await acme.signUserToken(employee.accountId, { audience: API });
  const actor = { organizationId: acme.id, accountId: employee.accountId };
  trackedActors.push(actor);
  return { employee, token, actor };
}

async function addEntry(
  person: Person,
  kind: "WORK" | "BREAK" | "REMOTE" | "BUSINESS_TRIP",
  start: string,
  end: string,
) {
  await withUser(getDb(), person.actor, (tx) =>
    tx.timeEntry.create({
      data: {
        id: uuidv7(),
        organizationId: acme.id,
        accountId: person.employee.accountId,
        employeeId: person.employee.employeeId,
        kind,
        startedAt: new Date(start),
        endedAt: new Date(end),
      },
    }),
  );
}

async function addAbsence(person: Person, startDate: string, endDate: string) {
  trackedOrgIds.add(acme.id);
  await withEventSync(getDb(), acme.id, (tx) =>
    tx.employeeAbsence.create({
      data: {
        organizationId: acme.id,
        resourceId: uuidv7(),
        employeeId: person.employee.employeeId,
        startDate,
        endDate,
        resourceVersion: 1,
      },
    }),
  );
}

function dailyTotalEvent(params: {
  employeeId: string;
  date: string;
  minutes: number;
  resourceVersion: number;
  resourceId?: string;
}) {
  const id = uuidv7();
  trackedEventIds.add(id);
  trackedOrgIds.add(acme.id);
  return kivotasksTimeLogDailyTotalChanged.create({
    id,
    source: "kivotasks",
    organizationId: acme.id,
    resourceType: "employee_day",
    resourceId: params.resourceId ?? kivotasksEmployeeDayResourceId(params.employeeId, params.date),
    resourceVersion: params.resourceVersion,
    data: { employeeId: params.employeeId, date: params.date, minutes: params.minutes },
  });
}

async function sendTotals(person: Person, totals: Record<string, number>) {
  const consumer = createCoreEventConsumer(getDb() as unknown as EventFeedDb);
  for (const [date, minutes] of Object.entries(totals)) {
    expect(
      await consumer.handle(
        dailyTotalEvent({ employeeId: person.employee.employeeId, date, minutes, resourceVersion: 1 }),
      ),
    ).toBe("processed");
  }
}

/** Tydzień Anny z Krakowa: przerwa, praca zdalna, nieobecność, wyjście służbowe przez północ i dzień bez zadań. */
async function seedAnnaWeek(anna: Person) {
  await addEntry(anna, "WORK", "2026-11-02T07:00:00Z", "2026-11-02T11:00:00Z");
  await addEntry(anna, "BREAK", "2026-11-02T11:00:00Z", "2026-11-02T11:30:00Z");
  await addEntry(anna, "WORK", "2026-11-02T11:30:00Z", "2026-11-02T15:30:00Z");
  await addEntry(anna, "REMOTE", "2026-11-03T08:00:00Z", "2026-11-03T16:00:00Z");
  await addEntry(anna, "BUSINESS_TRIP", "2026-11-05T21:00:00Z", "2026-11-06T01:00:00Z");
  await addAbsence(anna, "2026-11-04", "2026-11-04");
  await sendTotals(anna, { "2026-11-02": 420, "2026-11-04": 30, "2026-11-05": 0, "2026-11-06": 150 });
}

async function cleanupDb() {
  const db = getDb();
  for (const actor of trackedActors.splice(0)) {
    await withUser(db, actor, async (tx) => {
      await tx.timeEntry.deleteMany({});
      await tx.reportEmailSubscription.deleteMany({});
    });
  }
  for (const organizationId of trackedOrgIds) {
    await withEventSync(db, organizationId, async (tx) => {
      await tx.employeeAbsence.deleteMany({});
      await tx.taskTimeDailyTotal.deleteMany({});
    });
  }
  trackedOrgIds.clear();
  if (trackedEventIds.size > 0) {
    await db.processedEvent.deleteMany({ where: { eventId: { in: [...trackedEventIds] } } });
    trackedEventIds.clear();
  }
}

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "timotime",
        clientId: CLIENT_ID,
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
  fakeCore.resetAuditEntries();
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  delete process.env.TIMOTIME_CORE_JWKS;
  invalidatePermissionCache();
  resetMachineCoreTokenCache();
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch as typeof fetch);

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("timotime");
  krakowUnitId = acme.addUnit({ name: "Oddział Kraków", type: "BRANCH" }).id;
  warszawaUnitId = acme.addUnit({ name: "Oddział Warszawa", type: "BRANCH" }).id;
  const keys = TIMOTIME_PERMISSIONS.keys;
  employeeRoleId = acme.addRole({
    name: "Pracownik",
    product: "timotime",
    permissions: [keys["entries.read_own"], keys["entries.write_own"]],
  }).id;
  reportRoleId = acme.addRole({
    name: "Kierownik",
    product: "timotime",
    permissions: [keys["entries.read"], keys["reports.reconciliation"]],
  }).id;
  reportExportRoleId = acme.addRole({
    name: "Kierownik z eksportem",
    product: "timotime",
    permissions: [keys["entries.read"], keys["reports.reconciliation"], keys["reports.export"]],
  }).id;
});

afterEach(async () => {
  await cleanupDb();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("K-10: czas na zadaniach z KivoTasks i raport obecności", () => {
  it("zapisuje dzienną sumę ze zdarzenia, pomija starszą wersję i niezgodny zasób, a osoba widzi swój czas", async () => {
    const anna = await addPerson("Anna", "Nowak", krakowUnitId, [
      { roleId: employeeRoleId, scope: { type: "ORGANIZATION" } },
    ]);
    const employeeId = anna.employee.employeeId;
    const caller = { ...anna.actor, employeeId } as Caller;
    expect(await organizationHasTaskTime(caller)).toBe(false);

    const consumer = createCoreEventConsumer(getDb() as unknown as EventFeedDb);
    await consumer.handle(dailyTotalEvent({ employeeId, date: "2026-11-02", minutes: 420, resourceVersion: 2 }));
    // Spóźniona starsza suma nie nadpisuje nowszej
    await consumer.handle(dailyTotalEvent({ employeeId, date: "2026-11-02", minutes: 999, resourceVersion: 1 }));
    // Zasób innego dnia niż w danych: zdarzenie pominięte
    await consumer.handle(
      dailyTotalEvent({
        employeeId,
        date: "2026-11-03",
        minutes: 60,
        resourceVersion: 1,
        resourceId: kivotasksEmployeeDayResourceId(employeeId, "2026-11-04"),
      }),
    );
    // Suma 0 po usunięciu wpisów zostaje zapisana
    await consumer.handle(dailyTotalEvent({ employeeId, date: "2026-11-05", minutes: 30, resourceVersion: 1 }));
    await consumer.handle(dailyTotalEvent({ employeeId, date: "2026-11-05", minutes: 0, resourceVersion: 2 }));

    expect(await organizationHasTaskTime(caller)).toBe(true);
    const mine = await callJson(taskTimeRoute.GET, "/time/task-time?from=2026-11-02&to=2026-11-08", {
      token: anna.token,
    });
    expect(mine.status).toBe(200);
    expect(mine.body?.data).toEqual({
      from: "2026-11-02",
      to: "2026-11-08",
      days: [
        { date: "2026-11-02", minutes: 420 },
        { date: "2026-11-05", minutes: 0 },
      ],
    });

    const tooLong = await callJson(taskTimeRoute.GET, "/time/task-time?from=2026-11-01&to=2026-12-15", {
      token: anna.token,
    });
    expect(tooLong.status).toBe(422);
  });

  it("liczy raport tygodnia z oznaczeniami dni i ogranicza go do zakresu kierownika", async () => {
    const anna = await addPerson("Anna", "Nowak", krakowUnitId, [
      { roleId: employeeRoleId, scope: { type: "ORGANIZATION" } },
    ]);
    const jan = await addPerson("Jan", "Kowalski", warszawaUnitId, [
      { roleId: employeeRoleId, scope: { type: "ORGANIZATION" } },
    ]);
    const ewa = await addPerson("Ewa", "Zielińska", warszawaUnitId, [
      { roleId: reportRoleId, scope: { type: "ORGANIZATION" } },
    ]);
    const piotr = await addPerson("Piotr", "Wiśniewski", krakowUnitId, [
      { roleId: reportRoleId, scope: { type: "UNIT", unitId: krakowUnitId } },
    ]);
    await seedAnnaWeek(anna);
    await addEntry(jan, "WORK", "2026-11-02T07:00:00Z", "2026-11-02T15:00:00Z");
    await sendTotals(jan, { "2026-11-02": 480 });

    const denied = await callJson(reconciliationRoute.GET, `/reports/reconciliation?period=${WEEK}`, {
      token: anna.token,
    });
    expect(denied.status).toBe(403);
    expect(denied.body?.error.code).toBe("PERMISSION_DENIED");

    const all = await callJson(reconciliationRoute.GET, `/reports/reconciliation?period=${WEEK}`, {
      token: ewa.token,
    });
    expect(all.status).toBe(200);
    const report = all.body?.data;
    expect(report.period).toEqual({
      type: "WEEK",
      key: WEEK,
      from: "2026-11-02",
      to: "2026-11-08",
      previousKey: "2026-W44",
      nextKey: "2026-W46",
    });
    expect(report.persons.map((person: { employee: { lastName: string } }) => person.employee.lastName)).toEqual([
      "Kowalski",
      "Nowak",
    ]);
    const annaRow = report.persons[1];
    expect(annaRow).toMatchObject({ workMinutes: 1200, taskMinutes: 600, differenceMinutes: 600 });
    expect(annaRow.days).toEqual([
      { date: "2026-11-02", workMinutes: 480, taskMinutes: 420, differenceMinutes: 60, flags: [] },
      { date: "2026-11-03", workMinutes: 480, taskMinutes: 0, differenceMinutes: 480, flags: ["WORK_WITHOUT_TASKS"] },
      {
        date: "2026-11-04",
        workMinutes: 0,
        taskMinutes: 30,
        differenceMinutes: -30,
        flags: ["TASKS_OVER_WORK", "ABSENCE"],
      },
      { date: "2026-11-05", workMinutes: 120, taskMinutes: 0, differenceMinutes: 120, flags: ["WORK_WITHOUT_TASKS"] },
      { date: "2026-11-06", workMinutes: 120, taskMinutes: 150, differenceMinutes: -30, flags: ["TASKS_OVER_WORK"] },
    ]);
    expect(report.totals).toEqual({ workMinutes: 1680, taskMinutes: 1080, differenceMinutes: 600 });

    const krakow = await callJson(reconciliationRoute.GET, `/reports/reconciliation?period=${WEEK}`, {
      token: piotr.token,
    });
    expect(krakow.status).toBe(200);
    expect(krakow.body?.data.persons.map((person: { employee: { id: string } }) => person.employee.id)).toEqual([
      anna.employee.employeeId,
    ]);

    const month = await callJson(reconciliationRoute.GET, "/reports/reconciliation?period=2026-11", {
      token: ewa.token,
    });
    expect(month.body?.data.period).toMatchObject({ type: "MONTH", from: "2026-11-01", to: "2026-11-30" });
    expect(month.body?.data.totals).toEqual(report.totals);

    const missingWeek = await callJson(reconciliationRoute.GET, "/reports/reconciliation?period=2026-W60", {
      token: ewa.token,
    });
    expect(missingWeek.status).toBe(422);
  });

  it("pliki CSV, XLSX i PDF wymagają uprawnienia do eksportu i zapisują po jednym wpisie w dzienniku Core bez danych z raportu", async () => {
    const anna = await addPerson("Anna", "Nowak", krakowUnitId, [
      { roleId: employeeRoleId, scope: { type: "ORGANIZATION" } },
    ]);
    const ewa = await addPerson("Ewa", "Zielińska", warszawaUnitId, [
      { roleId: reportRoleId, scope: { type: "ORGANIZATION" } },
    ]);
    const marta = await addPerson("Marta", "Lis", warszawaUnitId, [
      { roleId: reportExportRoleId, scope: { type: "ORGANIZATION" } },
    ]);
    await seedAnnaWeek(anna);

    const deniedCsv = await call(csvRoute.GET, `/reports/reconciliation/csv?period=${WEEK}`, { token: ewa.token });
    const deniedXlsx = await call(xlsxRoute.GET, `/reports/reconciliation/xlsx?period=${WEEK}`, { token: ewa.token });
    const deniedPdf = await call(pdfRoute.GET, `/reports/reconciliation/pdf?period=${WEEK}`, { token: ewa.token });
    expect(deniedCsv.status).toBe(403);
    expect(deniedXlsx.status).toBe(403);
    expect(deniedPdf.status).toBe(403);
    expect(fakeCore.auditEntries()).toHaveLength(0);

    const response = await call(csvRoute.GET, `/reports/reconciliation/csv?period=${WEEK}`, { token: marta.token });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toContain(`obecnosc-a-czas-na-zadaniach-${WEEK}.csv`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-request-id")).toMatch(/^req_/);
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    expect(text.startsWith("\uFEFFNazwisko;Imię;Data;")).toBe(true);
    expect(text).toContain("Nowak;Anna;2026-11-03;480;0;480;tak;;\r\n");
    expect(text).toContain("Nowak;Anna;2026-11-04;0;30;-30;;tak;tak\r\n");

    const xlsxResponse = await call(xlsxRoute.GET, `/reports/reconciliation/xlsx?period=${WEEK}`, {
      token: marta.token,
    });
    expect(xlsxResponse.status).toBe(200);
    expect(xlsxResponse.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(xlsxResponse.headers.get("content-disposition")).toContain(`obecnosc-a-czas-na-zadaniach-${WEEK}.xlsx`);
    expect(xlsxResponse.headers.get("cache-control")).toBe("no-store");
    expect(xlsxResponse.headers.get("x-content-type-options")).toBe("nosniff");
    expect([...new Uint8Array(await xlsxResponse.arrayBuffer()).slice(0, 2)]).toEqual([0x50, 0x4b]);

    const pdfResponse = await call(pdfRoute.GET, `/reports/reconciliation/pdf?period=${WEEK}`, {
      token: marta.token,
    });
    expect(pdfResponse.status).toBe(200);
    expect(pdfResponse.headers.get("content-type")).toBe("application/pdf");
    expect(pdfResponse.headers.get("content-disposition")).toContain(`obecnosc-a-czas-na-zadaniach-${WEEK}.pdf`);
    expect(pdfResponse.headers.get("cache-control")).toBe("no-store");
    expect(pdfResponse.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new TextDecoder("ascii").decode(new Uint8Array(await pdfResponse.arrayBuffer()).slice(0, 5))).toBe("%PDF-");

    const entries = fakeCore.auditEntries();
    expect(entries).toHaveLength(3);
    expect(entries).toMatchObject([
      {
        organizationId: acme.id,
        actorAccountId: marta.employee.accountId,
        action: "timotime.report.reconciliation_exported",
        resourceType: "report_period",
        resourceId: WEEK,
        metadata: {
          report: "reconciliation",
          periodType: "WEEK",
          period: WEEK,
          format: "csv",
          scope: "ORGANIZATION",
          persons: 1,
        },
      },
      {
        organizationId: acme.id,
        actorAccountId: marta.employee.accountId,
        action: "timotime.report.reconciliation_exported",
        resourceType: "report_period",
        resourceId: WEEK,
        metadata: {
          report: "reconciliation",
          periodType: "WEEK",
          period: WEEK,
          format: "xlsx",
          scope: "ORGANIZATION",
          persons: 1,
        },
      },
      {
        organizationId: acme.id,
        actorAccountId: marta.employee.accountId,
        action: "timotime.report.reconciliation_exported",
        resourceType: "report_period",
        resourceId: WEEK,
        metadata: {
          report: "reconciliation",
          periodType: "WEEK",
          period: WEEK,
          format: "pdf",
          scope: "ORGANIZATION",
          persons: 1,
        },
      },
    ]);
    expect(JSON.stringify(entries.map((entry) => entry.metadata))).not.toContain("Nowak");
  });

  it("zapisuje ustawienie e-maila tylko z uprawnieniem do raportu i waliduje dzień", async () => {
    const anna = await addPerson("Anna", "Nowak", krakowUnitId, [
      { roleId: employeeRoleId, scope: { type: "ORGANIZATION" } },
    ]);
    const ewa = await addPerson("Ewa", "Zielińska", warszawaUnitId, [
      { roleId: reportRoleId, scope: { type: "ORGANIZATION" } },
    ]);

    const denied = await callJson(reportEmailRoute.PUT, "/me/report-email", {
      method: "PUT",
      token: anna.token,
      body: { frequency: "WEEKLY", weekday: 1 },
    });
    expect(denied.status).toBe(403);

    expect((await callJson(reportEmailRoute.GET, "/me/report-email", { token: ewa.token })).body?.data).toBeNull();
    const invalid = await callJson(reportEmailRoute.PUT, "/me/report-email", {
      method: "PUT",
      token: ewa.token,
      body: { frequency: "MONTHLY", monthDay: 31 },
    });
    expect(invalid.status).toBe(422);

    const saved = await callJson(reportEmailRoute.PUT, "/me/report-email", {
      method: "PUT",
      token: ewa.token,
      body: { frequency: "MONTHLY", monthDay: 3 },
    });
    expect(saved.status).toBe(200);
    expect(saved.body?.data).toEqual({ frequency: "MONTHLY", weekday: null, monthDay: 3, lastSentPeriod: null });
    const changed = await callJson(reportEmailRoute.PUT, "/me/report-email", {
      method: "PUT",
      token: ewa.token,
      body: { frequency: "WEEKLY", weekday: 1 },
    });
    expect(changed.body?.data).toEqual({ frequency: "WEEKLY", weekday: 1, monthDay: null, lastSentPeriod: null });

    const removed = await callJson(reportEmailRoute.DELETE, "/me/report-email", { method: "DELETE", token: ewa.token });
    expect(removed.status).toBe(204);
    expect((await callJson(reportEmailRoute.GET, "/me/report-email", { token: ewa.token })).body?.data).toBeNull();
  });

  it("harmonogram wysyła e-mail z linkiem raz na okres, od 9:00 i tylko osobom z uprawnieniem", async () => {
    const anna = await addPerson("Anna", "Nowak", krakowUnitId, [
      { roleId: employeeRoleId, scope: { type: "ORGANIZATION" } },
    ]);
    const ewa = await addPerson("Ewa", "Zielińska", warszawaUnitId, [
      { roleId: reportRoleId, scope: { type: "ORGANIZATION" } },
    ]);
    await callJson(reportEmailRoute.PUT, "/me/report-email", {
      method: "PUT",
      token: ewa.token,
      body: { frequency: "WEEKLY", weekday: 1 },
    });
    // Anna ustawiła e-mail, gdy miała jeszcze dostęp do raportu
    await withUser(getDb(), anna.actor, (tx) =>
      tx.reportEmailSubscription.create({
        data: { organizationId: acme.id, accountId: anna.employee.accountId, frequency: "WEEKLY", weekday: 1 },
      }),
    );

    const sent: {
      recipientAccountId: string;
      category: string;
      title: string;
      body: string;
      actionUrl?: string;
      key?: string;
    }[] = [];
    const core = {
      getProductPermissionSnapshot: vi.fn(async ({ query }: { query: { organizationId: string; accountId: string } }) =>
        fakeCore.buildPermissionSnapshot("timotime", query.organizationId, query.accountId),
      ),
      sendNotification: vi.fn(
        async (args: {
          body: { recipientAccountId: string; category: string; title: string; body: string; actionUrl?: string };
          headers: { "Idempotency-Key": string };
        }) => {
          sent.push({ ...args.body, key: args.headers["Idempotency-Key"] });
          return { status: "QUEUED" };
        },
      ),
    };
    const run = (now: string) =>
      runReportEmailsOnce({
        now: new Date(now),
        core: core as never,
        appUrl: APP_URL,
        timeZoneFor: async () => "Europe/Warsaw",
        warn: () => {},
      });

    await run("2026-11-09T07:30:00Z"); // poniedziałek 8:30 w Warszawie: za wcześnie
    expect(sent).toHaveLength(0);

    await run("2026-11-09T08:05:00Z"); // poniedziałek 9:05
    const mine = sent.filter((item) =>
      [ewa.employee.accountId, anna.employee.accountId].includes(item.recipientAccountId),
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]).toEqual({
      recipientAccountId: ewa.employee.accountId,
      category: "timotime.reports",
      title: "Raport obecności i czasu na zadaniach",
      body: "Raport za tydzień od 2 listopada do 8 listopada 2026 r. czeka w TimoTime.",
      actionUrl: `${APP_URL}/?period=${WEEK}#raporty`,
      key: `timotime-report:${ewa.employee.accountId}:${WEEK}`,
    });
    const settings = await callJson(reportEmailRoute.GET, "/me/report-email", { token: ewa.token });
    expect(settings.body?.data.lastSentPeriod).toBe(WEEK);

    await run("2026-11-09T12:00:00Z");
    expect(sent.filter((item) => item.recipientAccountId === ewa.employee.accountId)).toHaveLength(1);
    expect(sent.some((item) => item.recipientAccountId === anna.employee.accountId)).toBe(false);
  });
});
