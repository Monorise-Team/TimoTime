/**
 * Tryb wsparcia (ADR-0119): operator Monorise ogląda dane firmy za zgodą Ownera. Pełna droga na prawdziwych trasach:
 * logowanie, sesja w PostgreSQL, odczyt z wpisem w dzienniku firmy i odmowa każdej zmiany. Core udaje `createFakeCore`.
 */
import { checkSupportMode, createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import { uuidv7, withUser, type Actor } from "@timotime/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import * as callback from "@/app/api/auth/callback/route";
import * as signIn from "@/app/api/auth/sign-in/route";
import { config } from "@/server/config";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { CORE_MACHINE_SCOPES, CORE_PERMISSIONS_REGISTER_SCOPE } from "@/server/core-machine";
import { registerWithCore } from "@/server/core-registration";
import { getDb } from "@/server/db";
import { invalidatePermissionCache } from "@/server/permissions";
import { ROUTES } from "@/server/routes";
import { CONTRACT_ROUTES, dispatchNextRoute } from "./helpers/api-routes";
import { createFakeCoreRemindersFetch } from "./helpers/fake-core-reminders";

const API = "http://time.localhost:3300";
const FAKE_CORE_URL = "http://core.support.test";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";
const MONTH = "2026-11";

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let jan: Actor & { employeeId: string };
/** Firmy z tych testów, także założone przez `checkSupportMode`, żeby usunąć tylko ich sesje. */
let organizationSpy: MockInstance<FakeCore["organization"]>;
const startedAt = new Date("2026-11-24T08:00:00.000Z");
const endedAt = new Date("2026-11-24T16:00:00.000Z");

async function handler(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/auth/sign-in") return signIn.GET(request);
  if (pathname === "/api/auth/callback") return callback.GET(request);
  return dispatchNextRoute(request);
}

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="))
    .join("; ");

/** Zwykłe logowanie produktu, które w Core kończy operator z ważnym wejściem. */
async function signInAsOperator(entryId: string): Promise<string> {
  const started = await handler(new Request(`${API}/api/auth/sign-in`));
  const callbackUrl = fakeCore.approveSupportSignIn(entryId, started.headers.get("location") ?? "");
  return cookiesOf(await handler(new Request(callbackUrl, { headers: { cookie: cookiesOf(started) } })));
}

async function enterAsOperator() {
  const grant = fakeCore.grantSupportAccess(acme.id, { products: ["timotime"], durationHours: 48 });
  const entry = fakeCore.enterSupport(grant.id, { product: "timotime" });
  const cookie = await signInAsOperator(entry.id);
  const { origin, host } = new URL(config.appUrl);
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await handler(
      new Request(`${origin}/api/v1${path}`, {
        method,
        headers: { cookie, origin, host, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy odpowiedzi API swobodnie
    const { data, error } = (await response.json()) as { data: any; error: any };
    return { status: response.status, data, error };
  };
  return { grant, entry, send };
}

beforeAll(async () => {
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  delete process.env.TIMOTIME_CORE_JWKS;
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "timotime",
        clientId: "timotime-web",
        clientSecret: CLIENT_SECRET,
        scopes: [CORE_PERMISSIONS_REGISTER_SCOPE, ...CORE_MACHINE_SCOPES.split(" ")],
      },
    ],
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreRemindersFetch(fakeCore));
  // Prawdziwy manifest: operator dostaje tylko uprawnienia z `support: true`
  await registerWithCore({
    coreAuthUrl: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    clientId: "timotime-web",
    clientSecret: CLIENT_SECRET,
    fetch: fakeCore.fetch,
  });
  organizationSpy = vi.spyOn(fakeCore, "organization");

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("timotime");
  acme.addEmployee({ firstName: "Anna", lastName: "Nowak", isOwner: true, products: ["timotime"] });
  const { accountId, employeeId } = acme.addEmployee({
    firstName: "Jan",
    lastName: "Kowalski",
    products: ["timotime"],
  });
  jan = { organizationId: acme.id, accountId, employeeId };
  await withUser(getDb(), jan, (tx) =>
    tx.timeEntry.create({ data: { id: uuidv7(), ...jan, kind: "WORK", startedAt, endedAt } }),
  );
});

beforeEach(() => {
  // Jedna awaria dziennika ma dojść do produktu, a nie zniknąć w ponowieniu
  setCoreRetryForTests(false);
  invalidatePermissionCache();
  resetMachineCoreTokenCache();
});

afterAll(async () => {
  await withUser(getDb(), jan, (tx) => tx.timeEntry.deleteMany({}));
  const organizationIds = organizationSpy.mock.results.map(({ value }) => (value as FakeOrganizationBuilder).id);
  await getDb().session.deleteMany({ where: { organizationId: { in: organizationIds } } });
  setCoreRetryForTests();
  vi.restoreAllMocks();
});

describe("tryb wsparcia w TimoTime", () => {
  it("spełnia kontrakt: sam odczyt, dziennik przed danymi i odmowa tokenu w nagłówku", async () => {
    const result = await checkSupportMode({
      productKey: "timotime",
      audience: API,
      baseUrl: API,
      fakeCore,
      handler,
      routes: CONTRACT_ROUTES,
      support: { skip: [ROUTES.getMe.path] },
    });
    expect(result).toEqual({ passed: true, violations: [] });
  });

  it("`/me` pokazuje firmę, termin i możliwości bez rejestracji czasu, zatwierdzania i plików", async () => {
    const { entry, send } = await enterAsOperator();
    const { status, data } = await send("GET", "/me");
    expect(status).toBe(200);
    // Zgoda trwa 48 godzin, ale jedno wejście kończy się po 12 godzinach. Token zna termin co do sekundy
    const accessUntil = Date.parse(entry.enteredAt) + 12 * 60 * 60_000;
    const expiresAt = new Date(Math.floor(accessUntil / 1000) * 1000).toISOString();
    expect(data).toMatchObject({
      account: { email: null },
      employee: { fullName: "Zespół Monorise" },
      organization: { id: acme.id, name: "Acme" },
      apps: { products: [], portal: false },
      support: { expiresAt },
      capabilities: {
        trackOwnTime: false,
        viewTeam: true,
        viewTeamMonths: true,
        approveTime: false,
        viewReconciliation: true,
        exportReconciliation: false,
        exportTimesheets: false,
      },
    });
  });

  it("operator widzi wpis i miesiąc Jana, a Owner widzi te odczyty w dzienniku firmy", async () => {
    const { grant, send } = await enterAsOperator();
    const range = new URLSearchParams({ from: "2026-11-23T00:00:00.000Z", to: "2026-11-30T00:00:00.000Z" });
    const entries = await send("GET", `/team/entries?${range}`);
    expect(entries.data.entries).toMatchObject([{ employeeId: jan.employeeId, startedAt: startedAt.toISOString() }]);

    const team = await send("GET", `/team/months/${MONTH}`);
    expect(team.data.persons.map(({ canDecide }: { canDecide: boolean }) => canDecide)).toEqual([false, false]);
    const month = await send("GET", `/team/months/${MONTH}/employees/${jan.employeeId}`);
    expect(month.data).toMatchObject({ canDecide: false, totals: { workMinutes: 480 } });

    const views = fakeCore.auditEntries().filter(({ supportAccessGrantId }) => supportAccessGrantId === grant.id);
    expect(views.map(({ actorType, resourceId }) => [actorType, resourceId])).toEqual([
      ["OPERATOR", ROUTES.listTeamTimeEntries.path],
      ["OPERATOR", ROUTES.listTeamTimesheets.path],
      ["OPERATOR", ROUTES.getTeamTimesheet.path],
    ]);
    expect(views[2]?.metadata).toMatchObject({ month: MONTH, employeeId: jan.employeeId });
  });

  it("odmawia plików raportów i zmian z powodem, a po odwołaniu zgody nie zaczyna nowej sesji", async () => {
    const { grant, entry, send } = await enterAsOperator();
    for (const path of [
      `/team/months/${MONTH}/csv`,
      `/team/months/${MONTH}/xlsx`,
      `/team/months/${MONTH}/pdf`,
      "/reports/reconciliation/csv",
      "/reports/reconciliation/xlsx",
      "/reports/reconciliation/pdf",
    ]) {
      expect((await send("GET", path)).status).toBe(403);
    }
    const approve = await send("POST", `/team/months/${MONTH}/approve`, { employeeIds: [jan.employeeId] });
    expect(approve).toMatchObject({ status: 403, error: { message: "Tryb wsparcia pozwala tylko oglądać dane" } });

    fakeCore.revokeSupportAccess(grant.id);
    expect(await signInAsOperator(entry.id)).toBe("");
  });
});
