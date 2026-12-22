/**
 * Testy integracyjne K-05 (nieobecności z HiraHR, ADR-0105) na prawdziwej bazie PostgreSQL z RLS
 * (bez atrap w pamięci dla bazy) oraz z atrapą MonoriseCore (`createFakeCore` + `appendEvent`
 * z `@monorise-team/testing` 0.0.1-dev.32).
 *
 * Weryfikują:
 * - odbiór `hirahr.absence.approved` (tworzenie i aktualizacja) oraz `hirahr.absence.cancelled` (usunięcie),
 * - odporność na zdarzenia poza kolejnością (tombstone w `event_resource_versions` blokuje spóźnione `approved`),
 * - ignorowanie nieznanych typów zdarzeń i przesuwanie kursora,
 * - pomijanie dni nieobecności w przypomnieniach o czasie pracy (łącznie z grafikiem i polskimi świętami),
 * - wyświetlanie nieobecności w widoku zespołu kierownika (`/api/v1/team/current` i `/api/v1/team/entries`)
 *   w zakresie UNIT oraz ORGANIZATION bez rodzaju nieobecności,
 * - pełną izolację między firmami (RLS).
 *
 * Wymaga uruchomionej bazy testowej (`pnpm db:up && pnpm db:migrate`, rola `timo_time_app` z RLS).
 */
import { hirahrAbsenceApproved, hirahrAbsenceCancelled } from "@monorise-team/events";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import { TIMOTIME_PERMISSIONS } from "@timotime/contracts";
import { uuidv7, withEventSync, withTeamScope, withUser, type Actor } from "@timotime/db";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as teamCurrentRoute from "@/app/api/v1/team/current/route";
import * as teamEntriesRoute from "@/app/api/v1/team/entries/route";
import { invalidateCompanyCalendarCache } from "@/server/company-calendar";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import {
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_AUDIT_WRITE_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
} from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventPoller } from "@/server/event-feed";
import { invalidatePermissionCache } from "@/server/permissions";
import { resetTrackedReminderOrganizationsForTests } from "@/server/reminder-orgs";
import { createRemindersRunner } from "@/server/reminders";
import { getZonedDateTimeParts, type WorkSchedule } from "@/server/reminders-rules";
import { getTeamCurrentEntries } from "@/server/team-entries";
import {
  createFakeCoreRemindersFetch,
  type CapturedNotificationRequest,
  type FakeRemindersOrganizationConfig,
} from "./helpers/fake-core-reminders";
import { dbWithOwnFeedCursor } from "./helpers/own-feed-cursor";

const feedDb = () => dbWithOwnFeedCursor("core-absences-test");

const API = "http://time.localhost:3300";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.absences-db.test";
const APP_URL = "http://timo-time.localhost:3300";
const CLIENT_ID = "timotime-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";
const FAST_RETRY = { attempts: 3, baseDelayMs: 1, maxDelayMs: 5 } as const;
const FULL_TIME: WorkSchedule = { 1: 480, 2: 480, 3: 480, 4: 480, 5: 480, 6: 0, 7: 0 };

const originalEnv = { ...process.env };

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let organizationsConfig: Map<string, FakeRemindersOrganizationConfig>;
let employeeSchedules: Map<string, WorkSchedule | null>;
let queued: CapturedNotificationRequest[];

const trackedOrgIds = new Set<string>();
const trackedActors: Actor[] = [];
const trackedResourceIds = new Set<string>();
const trackedEventIds = new Set<string>();

function callApi(
  handler: (request: NextRequest, context: { params: Promise<Record<string, never>> }) => Promise<Response>,
  path: string,
  token: string,
) {
  const request = new NextRequest(`${BASE}${path}`, {
    method: "GET",
    headers: { host: "time.localhost:3300", authorization: `Bearer ${token}` },
  });
  return handler(request, { params: Promise.resolve({}) }).then(async (response) => ({
    status: response.status,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach sprawdzamy kształt JSON odpowiedzi
    body: (await response.json()) as { data: any; meta: { requestId: string }; error: any },
  }));
}

function appendAbsenceApproved(params: {
  organizationId: string;
  resourceId: string;
  employeeId: string;
  startDate: string;
  endDate: string;
  resourceVersion: number;
  id?: string;
}) {
  const eventId = params.id ?? uuidv7();
  trackedOrgIds.add(params.organizationId);
  trackedResourceIds.add(params.resourceId);
  trackedEventIds.add(eventId);
  return fakeCore.appendEvent(
    hirahrAbsenceApproved.create({
      id: eventId,
      source: "hirahr",
      organizationId: params.organizationId,
      resourceType: "absence",
      resourceId: params.resourceId,
      resourceVersion: params.resourceVersion,
      data: {
        employeeId: params.employeeId,
        startDate: params.startDate,
        endDate: params.endDate,
      },
    }),
  );
}

function appendAbsenceCancelled(params: {
  organizationId: string;
  resourceId: string;
  employeeId: string;
  startDate: string;
  endDate: string;
  resourceVersion: number;
  id?: string;
}) {
  const eventId = params.id ?? uuidv7();
  trackedOrgIds.add(params.organizationId);
  trackedResourceIds.add(params.resourceId);
  trackedEventIds.add(eventId);
  return fakeCore.appendEvent(
    hirahrAbsenceCancelled.create({
      id: eventId,
      source: "hirahr",
      organizationId: params.organizationId,
      resourceType: "absence",
      resourceId: params.resourceId,
      resourceVersion: params.resourceVersion,
      data: {
        employeeId: params.employeeId,
        startDate: params.startDate,
        endDate: params.endDate,
      },
    }),
  );
}

async function seedWorkEntry(params: {
  organizationId: string;
  accountId: string;
  employeeId: string;
  startedAt: string;
  endedAt: string | null;
}) {
  const actor: Actor = { organizationId: params.organizationId, accountId: params.accountId };
  trackedActors.push(actor);
  await withUser(getDb(), actor, (tx) =>
    tx.timeEntry.create({
      data: {
        id: uuidv7(Date.parse(params.startedAt)),
        organizationId: params.organizationId,
        accountId: params.accountId,
        employeeId: params.employeeId,
        kind: "WORK",
        startedAt: new Date(params.startedAt),
        endedAt: params.endedAt ? new Date(params.endedAt) : null,
      },
    }),
  );
}

async function readOrgAbsences(organizationId: string) {
  return withTeamScope(getDb(), { organizationId, accountId: uuidv7() }, { type: "ALL" }, (tx) =>
    tx.employeeAbsence.findMany({
      orderBy: [{ startDate: "asc" }, { resourceId: "asc" }],
    }),
  );
}

async function resetCursor(): Promise<void> {
  await feedDb().eventFeedCursor.upsert({
    where: { id: "core" },
    create: { id: "core", sequence: "0" },
    update: { sequence: "0" },
  });
}

async function cleanupDb(): Promise<void> {
  const db = getDb();
  const seenActors = new Set<string>();
  for (const actor of trackedActors.splice(0)) {
    const key = `${actor.organizationId}:${actor.accountId}`;
    if (seenActors.has(key)) continue;
    seenActors.add(key);
    await withUser(db, actor, (tx) => tx.timeEntry.deleteMany({}));
  }
  for (const orgId of trackedOrgIds) {
    await withEventSync(db, orgId, (tx) => tx.employeeAbsence.deleteMany({}));
  }
  trackedOrgIds.clear();

  if (trackedResourceIds.size > 0) {
    await db.eventResourceVersion.deleteMany({
      where: { resourceId: { in: [...trackedResourceIds] } },
    });
    trackedResourceIds.clear();
  }
  if (trackedEventIds.size > 0) {
    await db.processedEvent.deleteMany({
      where: { eventId: { in: [...trackedEventIds] } },
    });
    trackedEventIds.clear();
  }
  await resetCursor();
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

beforeEach(async () => {
  process.env = { ...originalEnv };
  fakeCore.reset();
  await resetCursor();

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("timotime");
  trackedOrgIds.add(acme.id);

  organizationsConfig = new Map([[acme.id, { timeZone: "Europe/Warsaw", defaultWorkSchedule: null }]]);
  employeeSchedules = new Map();
  queued = [];

  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  process.env.TIMOTIME_APP_URL = APP_URL;
  delete process.env.TIMOTIME_CORE_JWKS;
  invalidatePermissionCache();
  invalidateCompanyCalendarCache();
  resetMachineCoreTokenCache();
  resetTrackedReminderOrganizationsForTests();
  setCoreRetryForTests(FAST_RETRY);

  vi.spyOn(globalThis, "fetch").mockImplementation(
    createFakeCoreRemindersFetch(fakeCore, {
      organizations: organizationsConfig,
      employeeSchedules,
      expectedActionOrigin: APP_URL,
      onNotificationQueued: (req) => queued.push(req),
    }),
  );
});

afterEach(async () => {
  await cleanupDb();
  process.env = { ...originalEnv };
  vi.restoreAllMocks();
  setCoreRetryForTests();
  invalidatePermissionCache();
  invalidateCompanyCalendarCache();
  resetMachineCoreTokenCache();
  resetTrackedReminderOrganizationsForTests();
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("integracja K-05: nieobecności z HiraHR w TimoTime (PostgreSQL z RLS + FakeCore)", () => {
  it("tworzy nieobecność po approved, aktualizuje przy wyższej wersji, usuwa po cancelled i ignoruje nieznane typy", async () => {
    const anna = acme.addEmployee({ firstName: "Anna", lastName: "Nowak", products: ["timotime"] });
    const absenceId = uuidv7();
    const poller = createCoreEventPoller({ db: feedDb() });

    // 1. approved (v1) -> zapisuje nieobecność w bazie
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: absenceId,
      employeeId: anna.employeeId,
      startDate: "2026-12-07",
      endDate: "2026-12-11",
      resourceVersion: 1,
    });
    // Nieznane zdarzenie innego produktu w tym samym kanale -> ignorowane, ale przesuwa kursor
    fakeCore.appendEvent({
      id: uuidv7(),
      type: "kivo.issue.created",
      version: 1,
      source: "kivotasks",
      organizationId: acme.id,
      resourceType: "issue",
      resourceId: uuidv7(),
      resourceVersion: 1,
      occurredAt: new Date().toISOString(),
      data: { key: "KIV-1" },
    });

    const firstRun = await poller.runOnce();
    expect(firstRun).toMatchObject({ processed: 1, ignored: 1, stale: 0, duplicate: 0, cursor: "2", caughtUp: true });
    expect(await readOrgAbsences(acme.id)).toMatchObject([
      {
        organizationId: acme.id,
        resourceId: absenceId,
        employeeId: anna.employeeId,
        startDate: "2026-12-07",
        endDate: "2026-12-11",
        resourceVersion: 1,
      },
    ]);

    // 2. approved (v2) ze zmienionym zakresem -> aktualizuje istniejący wiersz
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: absenceId,
      employeeId: anna.employeeId,
      startDate: "2026-12-08",
      endDate: "2026-12-12",
      resourceVersion: 2,
    });
    const secondRun = await poller.runOnce();
    expect(secondRun).toMatchObject({ processed: 1, cursor: "3" });
    expect(await readOrgAbsences(acme.id)).toMatchObject([
      {
        resourceId: absenceId,
        startDate: "2026-12-08",
        endDate: "2026-12-12",
        resourceVersion: 2,
      },
    ]);

    // 3. cancelled (v3) -> usuwa wiersz nieobecności i zostawia tombstone wersji 3
    appendAbsenceCancelled({
      organizationId: acme.id,
      resourceId: absenceId,
      employeeId: anna.employeeId,
      startDate: "2026-12-08",
      endDate: "2026-12-12",
      resourceVersion: 3,
    });
    const thirdRun = await poller.runOnce();
    expect(thirdRun).toMatchObject({ processed: 1, cursor: "4" });
    expect(await readOrgAbsences(acme.id)).toEqual([]);

    const versionRow = await getDb().eventResourceVersion.findUnique({
      where: {
        consumer_resourceType_resourceId: {
          consumer: "timotime",
          resourceType: "absence",
          resourceId: absenceId,
        },
      },
    });
    expect(versionRow?.resourceVersion).toBe(3);
  });

  it("obsługuje zdarzenia poza kolejnością i nie odtwarza odwołanej nieobecności po spóźnionym approved", async () => {
    const anna = acme.addEmployee({ firstName: "Anna", lastName: "Nowak", products: ["timotime"] });
    const poller = createCoreEventPoller({ db: feedDb() });

    // Przypadek A: cancelled (v2) dociera ZANIM dotrze approved (v1)
    const cancelledFirstId = uuidv7();
    appendAbsenceCancelled({
      organizationId: acme.id,
      resourceId: cancelledFirstId,
      employeeId: anna.employeeId,
      startDate: "2026-12-07",
      endDate: "2026-12-11",
      resourceVersion: 2,
    });
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: cancelledFirstId,
      employeeId: anna.employeeId,
      startDate: "2026-12-07",
      endDate: "2026-12-11",
      resourceVersion: 1,
    });

    // Przypadek B: approved (v1) -> cancelled (v2) -> spóźnione approved (v1 z innym eventId)
    const cancelledThenLateApprovedId = uuidv7();
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: cancelledThenLateApprovedId,
      employeeId: anna.employeeId,
      startDate: "2026-12-14",
      endDate: "2026-12-16",
      resourceVersion: 1,
    });
    appendAbsenceCancelled({
      organizationId: acme.id,
      resourceId: cancelledThenLateApprovedId,
      employeeId: anna.employeeId,
      startDate: "2026-12-14",
      endDate: "2026-12-16",
      resourceVersion: 2,
    });
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: cancelledThenLateApprovedId,
      employeeId: anna.employeeId,
      startDate: "2026-12-14",
      endDate: "2026-12-16",
      resourceVersion: 1,
    });

    // Przypadek C: approved (v2) dociera przed starszym approved (v1) -> wygrywają daty z v2
    const newerBeforeOlderId = uuidv7();
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: newerBeforeOlderId,
      employeeId: anna.employeeId,
      startDate: "2026-12-21",
      endDate: "2026-12-22",
      resourceVersion: 2,
    });
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: newerBeforeOlderId,
      employeeId: anna.employeeId,
      startDate: "2026-12-21",
      endDate: "2026-12-23",
      resourceVersion: 1,
    });

    // Przypadek D: duplikat tego samego eventId dla approved (v2)
    const duplicateEventId = uuidv7();
    const dupAbsenceId = uuidv7();
    appendAbsenceApproved({
      id: duplicateEventId,
      organizationId: acme.id,
      resourceId: dupAbsenceId,
      employeeId: anna.employeeId,
      startDate: "2026-12-28",
      endDate: "2026-12-29",
      resourceVersion: 1,
    });
    appendAbsenceApproved({
      id: duplicateEventId,
      organizationId: acme.id,
      resourceId: dupAbsenceId,
      employeeId: anna.employeeId,
      startDate: "2026-12-28",
      endDate: "2026-12-29",
      resourceVersion: 1,
    });

    const summary = await poller.runOnce();
    expect(summary).toMatchObject({ processed: 5, stale: 3, duplicate: 1, ignored: 0 });

    const stored = await readOrgAbsences(acme.id);
    expect(stored).toHaveLength(2);
    expect(stored).toMatchObject([
      {
        resourceId: newerBeforeOlderId,
        startDate: "2026-12-21",
        endDate: "2026-12-22",
        resourceVersion: 2,
      },
      {
        resourceId: dupAbsenceId,
        startDate: "2026-12-28",
        endDate: "2026-12-29",
        resourceVersion: 1,
      },
    ]);
  });

  it("przypomnienia o czasie pracy pomijają dni nieobecności (Anna 7-11.12), a po odwołaniu wracają", async () => {
    const anna = acme.addEmployee({ firstName: "Anna", lastName: "Nowak", products: ["timotime"] });
    const piotr = acme.addEmployee({ firstName: "Piotr", lastName: "Zieliński", products: ["timotime"] });
    employeeSchedules.set(anna.employeeId, FULL_TIME);
    employeeSchedules.set(piotr.employeeId, FULL_TIME);

    // Anna przepracowała piątek 4.12; od poniedziałku 7.12 do piątku 11.12 ma zatwierdzoną nieobecność z HiraHR
    await seedWorkEntry({
      organizationId: acme.id,
      accountId: anna.accountId,
      employeeId: anna.employeeId,
      startedAt: "2026-12-04T07:00:00.000Z",
      endedAt: "2026-12-04T15:00:00.000Z",
    });

    const annaAbsenceId = uuidv7();
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: annaAbsenceId,
      employeeId: anna.employeeId,
      startDate: "2026-12-07",
      endDate: "2026-12-11",
      resourceVersion: 1,
    });
    const poller = createCoreEventPoller({ db: feedDb() });
    await poller.runOnce();

    const runner = createRemindersRunner({ db: getDb(), organizationIds: [acme.id] });

    // Wtorek 8.12 09:00 CET: Anna na nieobecności -> brak przypomnienia; Piotr bez wpisu za 7.12 -> dostaje przypomnienie
    await runner.runOnce(new Date("2026-12-08T08:00:00.000Z"));
    expect(queued.filter((n) => n.body.recipientAccountId === anna.accountId)).toHaveLength(0);
    expect(queued.filter((n) => n.body.recipientAccountId === piotr.accountId)).toHaveLength(1);

    // Piątek 11.12 15:00 CET: Anna nieobecna cały tydzień -> brak podsumowania tygodnia (Piotr dostaje podsumowanie)
    queued.length = 0;
    await runner.runOnce(new Date("2026-12-11T14:00:00.000Z"));
    expect(queued.filter((n) => n.body.recipientAccountId === anna.accountId)).toHaveLength(0);
    expect(
      queued.some((n) => n.body.recipientAccountId === piotr.accountId && n.idempotencyKey?.includes("week")),
    ).toBe(true);

    // Poniedziałek 14.12 09:00 CET: Anna wraca po nieobecności; poprzedni dzień pracy to piątek 4.12 (ma wpis WORK) -> brak przypomnienia
    queued.length = 0;
    await runner.runOnce(new Date("2026-12-14T08:00:00.000Z"));
    expect(queued.filter((n) => n.body.recipientAccountId === anna.accountId)).toHaveLength(0);

    // Po odwołaniu nieobecności na wtorek 15.12 (approved v1 -> cancelled v2) Anna dostaje przypomnienie w środę 16.12
    const cancelledDayId = uuidv7();
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: cancelledDayId,
      employeeId: anna.employeeId,
      startDate: "2026-12-15",
      endDate: "2026-12-15",
      resourceVersion: 1,
    });
    appendAbsenceCancelled({
      organizationId: acme.id,
      resourceId: cancelledDayId,
      employeeId: anna.employeeId,
      startDate: "2026-12-15",
      endDate: "2026-12-15",
      resourceVersion: 2,
    });
    await poller.runOnce();

    queued.length = 0;
    await runner.runOnce(new Date("2026-12-16T08:00:00.000Z")); // środa 16.12 09:00 CET
    const annaReminders = queued.filter((n) => n.body.recipientAccountId === anna.accountId);
    expect(annaReminders).toHaveLength(1);
    expect(annaReminders[0]?.idempotencyKey).toBe(`timotime-missing:${anna.employeeId}:2026-12-15`);
  });

  it("widok zespołu pokazuje nieobecności dzisiaj i w okresie w zakresie kierownika (UNIT/ORGANIZATION) oraz izoluje inne firmy", async () => {
    const krakow = acme.addUnit({ name: "Oddział Kraków", type: "BRANCH" });
    const krakowTeam = acme.addUnit({ name: "Zespół Kraków A", type: "TEAM", parentId: krakow.id });
    const warszawa = acme.addUnit({ name: "Oddział Warszawa", type: "BRANCH" });

    const managerRole = acme.addRole({
      name: "Kierownik",
      product: "timotime",
      permissions: [TIMOTIME_PERMISSIONS.keys["entries.read"]],
    });

    const jan = acme.addEmployee({ firstName: "Jan", lastName: "Kierownik", products: ["timotime"] });
    acme.assignRole({
      accountId: jan.accountId,
      roleId: managerRole.id,
      scope: { type: "UNIT", unitId: krakow.id },
    });
    const olaOwner = acme.addEmployee({ firstName: "Ola", lastName: "Właścicielka", isOwner: true });

    const anna = acme.addEmployee({
      firstName: "Anna",
      lastName: "Nowak",
      unitIds: [krakowTeam.id],
      products: ["timotime"],
    });
    const piotr = acme.addEmployee({
      firstName: "Piotr",
      lastName: "Zieliński",
      unitIds: [warszawa.id],
      products: ["timotime"],
    });

    // Druga firma Globex w tym samym kanale Core — jej nieobecności muszą pozostać całkowicie odizolowane
    const globex = fakeCore.organization({ name: "Globex", domain: "globex.test" });
    globex.grantEntitlement("timotime");
    trackedOrgIds.add(globex.id);
    organizationsConfig.set(globex.id, { timeZone: "Europe/Warsaw", defaultWorkSchedule: FULL_TIME });
    const globexOwner = globex.addEmployee({ firstName: "Marek", lastName: "Szef", isOwner: true });
    const celina = globex.addEmployee({ firstName: "Celina", lastName: "Obca", products: ["timotime"] });

    const todayWarsaw = getZonedDateTimeParts(new Date(), "Europe/Warsaw").dateKey;
    const annaDecAbsenceId = uuidv7();
    const piotrDecAbsenceId = uuidv7();
    const celinaDecAbsenceId = uuidv7();

    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: annaDecAbsenceId,
      employeeId: anna.employeeId,
      startDate: "2026-12-07",
      endDate: "2026-12-11",
      resourceVersion: 1,
    });
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: piotrDecAbsenceId,
      employeeId: piotr.employeeId,
      startDate: "2026-12-07",
      endDate: "2026-12-11",
      resourceVersion: 1,
    });
    appendAbsenceApproved({
      organizationId: globex.id,
      resourceId: celinaDecAbsenceId,
      employeeId: celina.employeeId,
      startDate: "2026-12-07",
      endDate: "2026-12-11",
      resourceVersion: 1,
    });

    const poller = createCoreEventPoller({ db: feedDb() });
    await poller.runOnce();

    const janToken = await acme.signUserToken(jan.accountId, { audience: API });
    const olaToken = await acme.signUserToken(olaOwner.accountId, { audience: API });
    const globexOwnerToken = await globex.signUserToken(globexOwner.accountId, { audience: API });

    // 1. Jan (UNIT Kraków) w okresie 7-11.12 widzi tylko Annę, bez rodzaju nieobecności (nie widzi Piotra ani Celiny)
    const janPeriod = await callApi(teamEntriesRoute.GET, "/team/entries?from=2026-12-07&to=2026-12-11", janToken);
    expect(janPeriod.status).toBe(200);
    expect(janPeriod.body.data.absences).toEqual([
      {
        id: annaDecAbsenceId,
        employeeId: anna.employeeId,
        startDate: "2026-12-07",
        endDate: "2026-12-11",
        employee: { id: anna.employeeId, firstName: "Anna", lastName: "Nowak" },
      },
    ]);
    // Upewnij się, że odpowiedź nie zawiera żadnego pola z rodzajem nieobecności
    expect(Object.keys(janPeriod.body.data.absences[0] as object).sort()).toEqual([
      "employee",
      "employeeId",
      "endDate",
      "id",
      "startDate",
    ]);

    // 2. Deterministyczne sprawdzenie getTeamCurrentEntries dla dnia w środku nieobecności 7-11.12
    const janCurrentOnDec8 = await getTeamCurrentEntries(
      {
        organizationId: acme.id,
        accountId: jan.accountId,
        employeeId: jan.employeeId,
        session: null,
        token: null,
        context: {
          accountId: jan.accountId,
          organizationId: acme.id,
          employeeId: jan.employeeId,
          sessionId: "sesja-test",
          authzRevision: jan.account.authzRevision,
          methods: [],
          mfa: false,
          clientId: CLIENT_ID,
          scopes: ["openid"],
          expiresAt: new Date(Date.now() + 60_000),
        },
      },
      { now: new Date("2026-12-08T09:00:00.000Z") },
    );
    expect(janCurrentOnDec8.absences.map((a) => a.id)).toEqual([annaDecAbsenceId]);

    // 3. Owner Acme (ORGANIZATION) widzi Annę i Piotra, ale NIGDY Celiny z Globex
    const olaPeriod = await callApi(teamEntriesRoute.GET, "/team/entries?from=2026-12-07&to=2026-12-11", olaToken);
    expect(olaPeriod.status).toBe(200);
    expect(olaPeriod.body.data.absences.map((a: { employeeId: string }) => a.employeeId)).toEqual([
      anna.employeeId,
      piotr.employeeId,
    ]);

    // 4. Owner Globex widzi wyłącznie Celinę, nigdy Anny ani Piotra z Acme
    const globexPeriod = await callApi(
      teamEntriesRoute.GET,
      "/team/entries?from=2026-12-07&to=2026-12-11",
      globexOwnerToken,
    );
    expect(globexPeriod.status).toBe(200);
    expect(globexPeriod.body.data.absences).toEqual([
      {
        id: celinaDecAbsenceId,
        employeeId: celina.employeeId,
        startDate: "2026-12-07",
        endDate: "2026-12-11",
        employee: { id: celina.employeeId, firstName: "Celina", lastName: "Obca" },
      },
    ]);

    // 5. Po odwołaniu nieobecności Anny znika ona z widoku zespołu
    appendAbsenceCancelled({
      organizationId: acme.id,
      resourceId: annaDecAbsenceId,
      employeeId: anna.employeeId,
      startDate: "2026-12-07",
      endDate: "2026-12-11",
      resourceVersion: 2,
    });
    await poller.runOnce();

    const janAfterCancel = await callApi(teamEntriesRoute.GET, "/team/entries?from=2026-12-07&to=2026-12-11", janToken);
    expect(janAfterCancel.status).toBe(200);
    expect(janAfterCancel.body.data.absences).toEqual([]);

    // 6. Trasa HTTP /api/v1/team/current pokazuje dzisiejsze nieobecności i izoluje firmy
    const annaTodayAbsenceId = uuidv7();
    const celinaTodayAbsenceId = uuidv7();
    appendAbsenceApproved({
      organizationId: acme.id,
      resourceId: annaTodayAbsenceId,
      employeeId: anna.employeeId,
      startDate: todayWarsaw,
      endDate: todayWarsaw,
      resourceVersion: 1,
    });
    appendAbsenceApproved({
      organizationId: globex.id,
      resourceId: celinaTodayAbsenceId,
      employeeId: celina.employeeId,
      startDate: todayWarsaw,
      endDate: todayWarsaw,
      resourceVersion: 1,
    });
    await poller.runOnce();

    const janCurrent = await callApi(teamCurrentRoute.GET, "/team/current", janToken);
    expect(janCurrent.status).toBe(200);
    expect(janCurrent.body.data.absences.map((a: { id: string }) => a.id)).toEqual([annaTodayAbsenceId]);

    const globexCurrent = await callApi(teamCurrentRoute.GET, "/team/current", globexOwnerToken);
    expect(globexCurrent.status).toBe(200);
    const globexCurrentIds = globexCurrent.body.data.absences.map((a: { id: string }) => a.id);
    expect(globexCurrentIds).toContain(celinaTodayAbsenceId);
    expect(globexCurrentIds).not.toContain(annaTodayAbsenceId);
  });
});
