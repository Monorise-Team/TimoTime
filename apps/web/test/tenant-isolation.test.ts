/**
 * Testy separacji firm na bazie PostgreSQL (ADR-0037) za pomocą `checkTenantIsolation`
 * z `@monorise-team/testing`: firma B nigdy nie odczyta wpisów czasu pracy firmy A
 * ani przez `withUser`, ani przez `withTeamScope`.
 *
 * Wymaga uruchomionej bazy testowej (`pnpm db:up && pnpm db:migrate`, rola `timo_time_app` z RLS).
 */
import { checkTenantIsolation, formatViolations } from "@monorise-team/testing";
import { uuidv7, withEventSync, withTeamScope, withUser, type Actor } from "@timotime/db";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/server/db";

afterAll(async () => {
  await getDb().$disconnect();
});

describe("Separacja firm w bazie danych (checkTenantIsolation, ADR-0037)", () => {
  it("withUser: firma B nigdy nie odczytuje wpisów czasu pracy firmy A", async () => {
    const db = getDb();
    const accountsByTenant = new Map<string, { actor: Actor; employeeId: string }>();

    const actorFor = (tenantId: string) => {
      let entry = accountsByTenant.get(tenantId);
      if (!entry) {
        entry = {
          actor: { organizationId: tenantId, accountId: uuidv7() },
          employeeId: uuidv7(),
        };
        accountsByTenant.set(tenantId, entry);
      }
      return entry;
    };

    const result = await checkTenantIsolation({
      seedAsTenant: async (tenantId) => {
        const { actor, employeeId } = actorFor(tenantId);
        await withUser(db, actor, (tx) =>
          tx.timeEntry.create({
            data: {
              id: uuidv7(),
              organizationId: actor.organizationId,
              accountId: actor.accountId,
              employeeId,
              kind: "WORK",
              startedAt: new Date("2026-11-24T08:00:00.000Z"),
              endedAt: new Date("2026-11-24T16:00:00.000Z"),
              note: "Wpis firmy A",
            },
          }),
        );
      },
      readAsTenant: async (tenantId) => {
        const { actor } = actorFor(tenantId);
        return withUser(db, actor, (tx) => tx.timeEntry.findMany());
      },
      cleanup: async ({ tenantAId, tenantBId }) => {
        for (const tenantId of [tenantAId, tenantBId]) {
          const entry = accountsByTenant.get(tenantId);
          if (entry) {
            await withUser(db, entry.actor, (tx) => tx.timeEntry.deleteMany({}));
          }
        }
      },
    });

    expect(result.passed, formatViolations(result.violations)).toBe(true);
  });

  it("withTeamScope (ALL): kierownik firmy B nigdy nie odczytuje wpisów pracowników firmy A", async () => {
    const db = getDb();
    const employeesByTenant = new Map<string, { owner: Actor; manager: Actor; employeeId: string }>();

    const actorsFor = (tenantId: string) => {
      let entry = employeesByTenant.get(tenantId);
      if (!entry) {
        entry = {
          owner: { organizationId: tenantId, accountId: uuidv7() },
          manager: { organizationId: tenantId, accountId: uuidv7() },
          employeeId: uuidv7(),
        };
        employeesByTenant.set(tenantId, entry);
      }
      return entry;
    };

    const result = await checkTenantIsolation({
      seedAsTenant: async (tenantId) => {
        const { owner, employeeId } = actorsFor(tenantId);
        await withUser(db, owner, (tx) =>
          tx.timeEntry.create({
            data: {
              id: uuidv7(),
              organizationId: owner.organizationId,
              accountId: owner.accountId,
              employeeId,
              kind: "REMOTE",
              startedAt: new Date("2026-11-24T09:00:00.000Z"),
              endedAt: null,
              note: "Praca zdalna firmy A",
            },
          }),
        );
      },
      readAsTenant: async (tenantId) => {
        const { manager } = actorsFor(tenantId);
        return withTeamScope(db, manager, { type: "ALL" }, (tx) => tx.timeEntry.findMany());
      },
      cleanup: async ({ tenantAId, tenantBId }) => {
        for (const tenantId of [tenantAId, tenantBId]) {
          const entry = employeesByTenant.get(tenantId);
          if (entry) {
            await withUser(db, entry.owner, (tx) => tx.timeEntry.deleteMany({}));
          }
        }
      },
    });

    expect(result.passed, formatViolations(result.violations)).toBe(true);
  });

  it("withTeamScope (EMPLOYEES): podanie employeeId z firmy A nie ujawnia jej wpisów firmie B", async () => {
    const db = getDb();
    const sharedTargetEmployeeId = uuidv7();
    const seededOwners = new Map<string, Actor>();

    const result = await checkTenantIsolation({
      seedAsTenant: async (tenantId) => {
        const owner: Actor = { organizationId: tenantId, accountId: uuidv7() };
        seededOwners.set(tenantId, owner);
        await withUser(db, owner, (tx) =>
          tx.timeEntry.create({
            data: {
              id: uuidv7(),
              organizationId: owner.organizationId,
              accountId: owner.accountId,
              employeeId: sharedTargetEmployeeId,
              kind: "WORK",
              startedAt: new Date("2026-11-24T08:00:00.000Z"),
              endedAt: new Date("2026-11-24T12:00:00.000Z"),
            },
          }),
        );
      },
      readAsTenant: async (tenantId) => {
        const manager: Actor = { organizationId: tenantId, accountId: uuidv7() };
        return withTeamScope(db, manager, { type: "EMPLOYEES", employeeIds: [sharedTargetEmployeeId] }, (tx) =>
          tx.timeEntry.findMany(),
        );
      },
      cleanup: async ({ tenantAId, tenantBId }) => {
        for (const tenantId of [tenantAId, tenantBId]) {
          const owner = seededOwners.get(tenantId);
          if (owner) {
            await withUser(db, owner, (tx) => tx.timeEntry.deleteMany({}));
          }
        }
      },
    });

    expect(result.passed, formatViolations(result.violations)).toBe(true);
  });

  it("employee_absences (withTeamScope ALL): kierownik firmy B nigdy nie odczytuje nieobecności firmy A", async () => {
    const db = getDb();

    const result = await checkTenantIsolation({
      seedAsTenant: async (tenantId) => {
        await withEventSync(db, tenantId, (tx) =>
          tx.employeeAbsence.create({
            data: {
              organizationId: tenantId,
              resourceId: uuidv7(),
              employeeId: uuidv7(),
              startDate: "2026-12-07",
              endDate: "2026-12-11",
              resourceVersion: 1,
            },
          }),
        );
      },
      readAsTenant: async (tenantId) => {
        const manager: Actor = { organizationId: tenantId, accountId: uuidv7() };
        return withTeamScope(db, manager, { type: "ALL" }, (tx) => tx.employeeAbsence.findMany());
      },
      cleanup: async ({ tenantAId, tenantBId }) => {
        for (const tenantId of [tenantAId, tenantBId]) {
          await withEventSync(db, tenantId, (tx) => tx.employeeAbsence.deleteMany({}));
        }
      },
    });

    expect(result.passed, formatViolations(result.violations)).toBe(true);
  });

  it("employee_absences (withTeamScope EMPLOYEES): podanie employeeId z firmy A nie ujawnia jej nieobecności firmie B", async () => {
    const db = getDb();
    const sharedTargetEmployeeId = uuidv7();

    const result = await checkTenantIsolation({
      seedAsTenant: async (tenantId) => {
        await withEventSync(db, tenantId, (tx) =>
          tx.employeeAbsence.create({
            data: {
              organizationId: tenantId,
              resourceId: uuidv7(),
              employeeId: sharedTargetEmployeeId,
              startDate: "2026-12-07",
              endDate: "2026-12-11",
              resourceVersion: 1,
            },
          }),
        );
      },
      readAsTenant: async (tenantId) => {
        const manager: Actor = { organizationId: tenantId, accountId: uuidv7() };
        return withTeamScope(db, manager, { type: "EMPLOYEES", employeeIds: [sharedTargetEmployeeId] }, (tx) =>
          tx.employeeAbsence.findMany(),
        );
      },
      cleanup: async ({ tenantAId, tenantBId }) => {
        for (const tenantId of [tenantAId, tenantBId]) {
          await withEventSync(db, tenantId, (tx) => tx.employeeAbsence.deleteMany({}));
        }
      },
    });

    expect(result.passed, formatViolations(result.violations)).toBe(true);
  });

  it("task_time_daily_totals (withTeamScope EMPLOYEES): ten sam employeeId nie ujawnia sum firmy A firmie B", async () => {
    const db = getDb();
    const sharedTargetEmployeeId = uuidv7();

    const result = await checkTenantIsolation({
      seedAsTenant: async (tenantId) => {
        await withEventSync(db, tenantId, (tx) =>
          tx.taskTimeDailyTotal.create({
            data: {
              organizationId: tenantId,
              employeeId: sharedTargetEmployeeId,
              workDate: "2026-12-16",
              minutes: 410,
              resourceVersion: 1,
            },
          }),
        );
      },
      readAsTenant: async (tenantId) => {
        const manager: Actor = { organizationId: tenantId, accountId: uuidv7() };
        return withTeamScope(db, manager, { type: "EMPLOYEES", employeeIds: [sharedTargetEmployeeId] }, (tx) =>
          tx.taskTimeDailyTotal.findMany(),
        );
      },
      cleanup: async ({ tenantAId, tenantBId }) => {
        for (const tenantId of [tenantAId, tenantBId]) {
          await withEventSync(db, tenantId, (tx) => tx.taskTimeDailyTotal.deleteMany({}));
        }
      },
    });

    expect(result.passed, formatViolations(result.violations)).toBe(true);
  });

  it("report_email_subscriptions (withUser): osoba z firmy B nie widzi ustawień e-maili firmy A", async () => {
    const db = getDb();
    const actors = new Map<string, Actor>();
    const actorFor = (tenantId: string): Actor => {
      let actor = actors.get(tenantId);
      if (!actor) {
        actor = { organizationId: tenantId, accountId: uuidv7() };
        actors.set(tenantId, actor);
      }
      return actor;
    };

    const result = await checkTenantIsolation({
      seedAsTenant: async (tenantId) => {
        const actor = actorFor(tenantId);
        await withUser(db, actor, (tx) =>
          tx.reportEmailSubscription.create({
            data: { organizationId: tenantId, accountId: actor.accountId, frequency: "WEEKLY", weekday: 1 },
          }),
        );
      },
      readAsTenant: async (tenantId) => withUser(db, actorFor(tenantId), (tx) => tx.reportEmailSubscription.findMany()),
      cleanup: async ({ tenantAId, tenantBId }) => {
        for (const tenantId of [tenantAId, tenantBId]) {
          await withUser(db, actorFor(tenantId), (tx) => tx.reportEmailSubscription.deleteMany({}));
        }
      },
    });

    expect(result.passed, formatViolations(result.violations)).toBe(true);
  });
});
