/**
 * K-26 (ADR-0120): część TimoTime w eksporcie danych firmy. Prawdziwy PostgreSQL z RLS i atrapa Core.
 */
import { uuidv7 } from "@monorise-team/events";
import { CoreApiError } from "@monorise-team/sdk";
import type { ExportWriter } from "@monorise-team/sdk/exports";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import {
  applyPersonRemovalScope,
  Prisma,
  withCompanyExport,
  withCorrectionDecision,
  withTimesheetApproval,
  withUser,
} from "@timotime/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getMachineCoreClient, resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES } from "@/server/core-machine";
import {
  collectCompanyData,
  createTimoTimeDataExports,
  EXPORTED_MODELS,
  NOT_EXPORTED_MODELS,
  type CollectOptions,
} from "@/server/data-exports";
import { getDb } from "@/server/db";

const FAKE_CORE_URL = "http://core.data-exports.test";
const CLIENT = { clientId: "timotime-web", clientSecret: "sekret-klienta-tylko-do-testow" };
const at = (value: string) => new Date(`${value}Z`);

interface Person {
  organizationId: string;
  accountId: string;
  employeeId: string;
}

type Row = Record<string, unknown>;

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let beta: FakeOrganizationBuilder;
let anna: Person;
let jan: Person;
const people: Person[] = [];

const addPerson = (organization: FakeOrganizationBuilder, firstName: string, lastName: string): Person => {
  const { accountId, employeeId } = organization.addEmployee({ firstName, lastName, products: ["timotime"] });
  const person = { organizationId: organization.id, accountId, employeeId };
  people.push(person);
  return person;
};

const addEntry = (person: Person, day: string, note: string | null = null) =>
  withUser(getDb(), person, (tx) =>
    tx.timeEntry.create({
      data: {
        ...person,
        id: uuidv7(),
        kind: "WORK",
        startedAt: at(`${day}T07:00:00`),
        endedAt: at(`${day}T15:30:00`),
        note,
      },
    }),
  );

/** Zbiera tabele do pamięci w kształcie pliku JSON. */
async function collect(organizationId: string, options: Partial<CollectOptions> = {}) {
  const tables = new Map<string, Row[]>();
  const writer: ExportWriter = {
    addTable: async ({ name, columns, rows }) => {
      const list: Row[] = [];
      for await (const row of rows) {
        list.push(Object.fromEntries(columns.map(({ key, value }) => [key, value(row)])));
      }
      tables.set(name, list);
    },
    addFile: () => Promise.reject(new Error("TimoTime nie ma plików")),
    describeFolder: () => {},
  };
  const job = { organizationId, organizationName: "Acme", exportId: uuidv7(), attempt: 1 };
  await collectCompanyData(writer, job, new AbortController().signal, {
    db: getDb(),
    core: getMachineCoreClient(),
    ...options,
  });
  return tables;
}

describe("eksport danych firmy", () => {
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

  beforeEach(() => {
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
    jan = addPerson(acme, "Jan", "Kowalski");
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    // Zatwierdzony miesiąc blokuje usuwanie wpisów, więc sprzątamy tą samą drogą co po usunięciu danych osoby
    const db = getDb();
    for (const { organizationId, employeeId } of people.splice(0)) {
      const requestId = uuidv7();
      await db.$transaction(async (tx) => {
        await tx.personRemoval.create({ data: { requestId, organizationId, employeeId } });
        await applyPersonRemovalScope(tx, organizationId, employeeId);
        await tx.timeCorrection.deleteMany({ where: { organizationId, employeeId } });
        await tx.timesheet.deleteMany({ where: { organizationId, employeeId } });
        await tx.timeEntry.deleteMany({ where: { organizationId, employeeId } });
      });
    }
  });

  afterAll(() => setCoreRetryForTests());

  it("odbiera zlecenie z Core, wysyła archiwum i potwierdza swoją część", async () => {
    await addEntry(anna, "2026-11-26");
    const { id } = fakeCore.requestDataExport(acme.id);
    await createTimoTimeDataExports().runOnce();
    expect(fakeCore.dataExports(acme.id)).toMatchObject([
      {
        id,
        parts: [
          { product: null, completedAt: null },
          { product: "timotime", completedAt: expect.any(String), files: [{ name: "timotime-1.zip" }] },
        ],
      },
    ]);
  });

  it("oddaje czas pracy, poprawki i miesiące wszystkich osób z firmy, a z innej firmy nic", async () => {
    await addEntry(jan, "2026-11-27", "Wizyta u klienta");
    await addEntry(anna, "2026-11-26");
    await addEntry(addPerson(beta, "Ola", "Obca"), "2026-11-27", "Tajne Beta");
    const correctionId = uuidv7();
    await withUser(getDb(), jan, (tx) =>
      tx.timeCorrection.create({
        data: {
          ...jan,
          id: correctionId,
          action: "ADD",
          entryId: uuidv7(),
          kind: "REMOTE",
          startedAt: at("2026-11-12T07:00:00"),
          endedAt: at("2026-11-12T15:00:00"),
          reason: "Brak wpisu",
        },
      }),
    );
    await withCorrectionDecision(getDb(), anna, { correctionId, employeeId: jan.employeeId }, (tx) =>
      tx.timeCorrection.update({
        where: { id: correctionId },
        data: {
          status: "REJECTED",
          decidedByAccountId: anna.accountId,
          decidedAt: at("2026-12-01T09:00:00"),
          decisionNote: "Tego dnia był urlop",
        },
      }),
    );
    const day = {
      date: "2026-11-27",
      workMinutes: 510,
      normMinutes: 480,
      overtimeMinutes: 30,
      nightMinutes: 0,
      dayOff: false,
      absent: false,
    };
    await withTimesheetApproval(getDb(), anna, jan.employeeId, (tx) =>
      tx.timesheet.create({
        data: {
          ...jan,
          month: "2026-11",
          timeZone: "Europe/Warsaw",
          periodStart: at("2026-10-31T23:00:00"),
          periodEnd: at("2026-11-30T23:00:00"),
          status: "APPROVED",
          revision: 1,
          resourceVersion: 1,
          days: [day],
          totals: {
            workMinutes: 510,
            normMinutes: 480,
            overtimeMinutes: 30,
            nightMinutes: 0,
            dayOffWorkMinutes: 0,
            absentDays: 0,
          },
          approvedByAccountId: anna.accountId,
          approvedAt: at("2026-12-02T08:00:00"),
        },
      }),
    );

    const tables = await collect(acme.id);

    expect([...tables.keys()]).toEqual(["czas-pracy", "poprawki-czasu", "miesiace", "dni-miesiecy"]);
    expect(tables.get("czas-pracy")).toMatchObject([
      { employee: "Jan Kowalski", employeeId: jan.employeeId, kind: "Praca", minutes: 510, note: "Wizyta u klienta" },
      { employee: "Anna Nowak", minutes: 510, note: null },
    ]);
    expect(tables.get("poprawki-czasu")).toMatchObject([
      {
        employee: "Jan Kowalski",
        action: "Dodanie wpisu",
        kind: "Praca zdalna",
        status: "Odrzucona",
        decidedBy: "Anna Nowak",
        decisionNote: "Tego dnia był urlop",
      },
    ]);
    expect(tables.get("miesiace")).toMatchObject([
      {
        month: "2026-11",
        employee: "Jan Kowalski",
        status: "Zatwierdzony",
        overtimeMinutes: 30,
        approvedBy: "Anna Nowak",
      },
    ]);
    expect(tables.get("dni-miesiecy")).toEqual([
      expect.objectContaining({ ...day, employee: "Jan Kowalski", employeeId: jan.employeeId }),
    ]);
    expect(JSON.stringify([...tables.values()])).not.toContain("Tajne Beta");
  });

  it("czyta duże tabele stronami, bez zgubionych i powtórzonych wierszy", async () => {
    const days = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];
    for (const day of days) await addEntry(jan, day);
    for (const pageSize of [2, 5]) {
      const rows = (await collect(acme.id, { pageSize })).get("czas-pracy")!;
      expect(rows.map((row) => (row.startedAt as Date).toISOString().slice(0, 10))).toEqual(days);
    }
  });

  it("po końcu dostępu oddaje dane bez nazwisk, a przy awarii Core przerywa próbę", async () => {
    await addEntry(jan, "2026-11-27");
    const failing = (status: number) => ({
      listProductDirectoryEmployees: () =>
        Promise.reject(new CoreApiError({ status, code: "X", message: "Odmowa", details: [], requestId: "r" })),
    });
    const rows = (await collect(acme.id, { core: failing(403) })).get("czas-pracy")!;
    expect(rows).toMatchObject([{ employee: undefined, employeeId: jan.employeeId }]);
    await expect(collect(acme.id, { core: failing(503) })).rejects.toThrow("Odmowa");
  });

  it("nie pozwala nic zapisać w transakcji eksportu", async () => {
    await expect(
      withCompanyExport(getDb(), acme.id, (tx) => tx.timeEntry.deleteMany({ where: { organizationId: acme.id } })),
    ).rejects.toThrow(/read-only transaction/);
  });

  it("zna każdą tabelę w bazie", () => {
    expect([...EXPORTED_MODELS, ...Object.keys(NOT_EXPORTED_MODELS)].sort()).toEqual(
      Object.keys(Prisma.ModelName).sort(),
    );
  });
});
