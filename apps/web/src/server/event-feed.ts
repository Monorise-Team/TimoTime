import "server-only";
import {
  coreEvents,
  createEventConsumer,
  createEventFeedPoller,
  defineEventCatalog,
  hirahrEvents,
  kivotasksEmployeeDayResourceId,
  kivotasksEvents,
  type EventConsumer,
  type EventEnvelope,
  type EventFeedPoller,
  type EventHandler,
  type EventHandlers,
  type FeedPage,
} from "@monorise-team/events";
import type { CoreClient } from "@monorise-team/sdk";
import { TIMOTIME_PERMISSIONS } from "@timotime/contracts";
import { applyEventSyncScope, type Tx } from "@timotime/db";
import { invalidateCompanyCalendarCache } from "./company-calendar";
import { config } from "./config";
import { getMachineCoreClient } from "./core";
import { shouldSkipCompany, wakeDataDeletions } from "./data-deletions";
import { wakeDataExports } from "./data-exports";
import { getDb } from "./db";
import { invalidatePermissionCache } from "./permissions";
import { isPersonRemoved, removePersonInTx } from "./person-removals";
import { trackOrganizationForReminders } from "./reminder-orgs";

const CORE_EVENT_CONSUMER_NAME = "timotime";
const CORE_FEED_CURSOR_ID = "core";
const DEFAULT_FEED_LIMIT = 100;
const ABSENCE_RESOURCE_TYPE = "absence";
const EMPLOYEE_DAY_RESOURCE_TYPE = "employee_day";

/**
 * Połączony katalog zdarzeń odbieranych z kanału Core: Core, HiraHR (K-05, ADR-0105) oraz dzienne sumy czasu
 * na zadaniach z KivoTasks (K-10, ADR-0115).
 */
const TIMOTIME_EVENT_CATALOG = defineEventCatalog([
  ...coreEvents.definitions,
  ...hirahrEvents.definitions,
  ...kivotasksEvents.definitions,
]);

type TimoTimeEventHandlers = EventHandlers<typeof TIMOTIME_EVENT_CATALOG.definitions, EventFeedTx>;

interface TaskTimeDailyTotalKey {
  organizationId_employeeId_workDate: { organizationId: string; employeeId: string; workDate: string };
}

/** Minimalny podzbiór klienta transakcji potrzebny odbiorcy zdarzeń (ułatwia wstrzyknięcie atrapy w testach). */
export interface EventFeedTx {
  $executeRaw?: Tx["$executeRaw"];
  $queryRaw?: Tx["$queryRaw"];
  processedEvent: {
    findUnique(args: { where: { consumer_eventId: { consumer: string; eventId: string } } }): Promise<unknown | null>;
    create(args: { data: { consumer: string; eventId: string; processedAt: Date } }): Promise<unknown>;
  };
  eventResourceVersion?: {
    findUnique(args: {
      where: {
        consumer_resourceType_resourceId: {
          consumer: string;
          resourceType: string;
          resourceId: string;
        };
      };
      select: { resourceVersion: true };
    }): Promise<{ resourceVersion: number } | null>;
    upsert(args: {
      where: {
        consumer_resourceType_resourceId: {
          consumer: string;
          resourceType: string;
          resourceId: string;
        };
      };
      create: {
        consumer: string;
        resourceType: string;
        resourceId: string;
        resourceVersion: number;
      };
      update: { resourceVersion: number };
    }): Promise<unknown>;
  };
  employeeAbsence?: {
    upsert(args: {
      where: {
        organizationId_resourceId: {
          organizationId: string;
          resourceId: string;
        };
      };
      create: {
        organizationId: string;
        resourceId: string;
        employeeId: string;
        startDate: string;
        endDate: string;
        resourceVersion: number;
      };
      update: {
        employeeId: string;
        startDate: string;
        endDate: string;
        resourceVersion: number;
      };
    }): Promise<unknown>;
    deleteMany(args: { where: { organizationId: string; resourceId: string } }): Promise<unknown>;
  };
  taskTimeDailyTotal?: {
    findUnique(args: {
      where: TaskTimeDailyTotalKey;
      select: { resourceVersion: true };
    }): Promise<{ resourceVersion: number } | null>;
    upsert(args: {
      where: TaskTimeDailyTotalKey;
      create: {
        organizationId: string;
        employeeId: string;
        workDate: string;
        minutes: number;
        resourceVersion: number;
      };
      update: { minutes: number; resourceVersion: number };
    }): Promise<unknown>;
  };
}

/**
 * Kolejność wersji nieobecności przy równoległych pollerach: blokada transakcyjna na (konsument, nieobecność), potem
 * odczyt zapisanej wersji. Starsze albo równe zdarzenie jest pomijane, więc `approved` z niższą wersją nigdy nie
 * nadpisze nowszego `cancelled` (i odwrotnie).
 */
async function claimAbsenceVersion(
  stores: AbsenceTxStores,
  consumer: string,
  resourceId: string,
  resourceVersion: number,
): Promise<boolean> {
  const lockKey = `absence-version:${consumer}:${resourceId}`;
  await stores.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}::text, 0))`;
  const stored = await stores.eventResourceVersion.findUnique({
    where: {
      consumer_resourceType_resourceId: { consumer, resourceType: ABSENCE_RESOURCE_TYPE, resourceId },
    },
    select: { resourceVersion: true },
  });
  return !stored || stored.resourceVersion < resourceVersion;
}

/** Minimalny podzbiór klienta bazy danych potrzebny kanałowi zdarzeń Core. */
export interface EventFeedDb {
  $transaction<R>(fn: (tx: EventFeedTx) => Promise<R>): Promise<R>;
  eventFeedCursor: {
    findUnique(args: { where: { id: string } }): Promise<{ sequence: string } | null>;
    upsert(args: {
      where: { id: string };
      create: { id: string; sequence: string };
      update: { sequence: string };
    }): Promise<unknown>;
  };
}

export interface CreateCoreEventPollerOptions {
  db?: EventFeedDb;
  core?: Pick<CoreClient, "listProductEvents">;
  fetchPage?: (after: string | null, limit: number) => Promise<FeedPage>;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

function requireAbsenceTxStores(tx: EventFeedTx): {
  $executeRaw: Tx["$executeRaw"];
  employeeAbsence: NonNullable<EventFeedTx["employeeAbsence"]>;
  eventResourceVersion: NonNullable<EventFeedTx["eventResourceVersion"]>;
} {
  if (!tx.$executeRaw || !tx.employeeAbsence || !tx.eventResourceVersion) {
    throw new Error("Klient transakcji kanału zdarzeń nie udostępnia tabel nieobecności HiraHR");
  }
  return {
    $executeRaw: tx.$executeRaw.bind(tx),
    employeeAbsence: tx.employeeAbsence,
    eventResourceVersion: tx.eventResourceVersion,
  };
}

type AbsenceTxStores = ReturnType<typeof requireAbsenceTxStores>;

function requireTaskTimeTxStores(tx: EventFeedTx): {
  $executeRaw: Tx["$executeRaw"];
  taskTimeDailyTotal: NonNullable<EventFeedTx["taskTimeDailyTotal"]>;
} {
  if (!tx.$executeRaw || !tx.taskTimeDailyTotal) {
    throw new Error("Klient transakcji kanału zdarzeń nie udostępnia tabeli dziennych sum czasu na zadaniach");
  }
  return { $executeRaw: tx.$executeRaw.bind(tx), taskTimeDailyTotal: tx.taskTimeDailyTotal };
}

/** Spóźnione zdarzenie nie może odtworzyć danych firmy, które usunięto po końcu umowy (K-26, ADR-0120). */
function skipRemovedCompanies(handlers: TimoTimeEventHandlers): TimoTimeEventHandlers {
  const guarded = Object.entries(handlers).map(([type, handler]) => {
    const run = handler as EventHandler<EventEnvelope, EventFeedTx>;
    const guardedRun: typeof run = async (event, context) => {
      if (await shouldSkipCompany(context.tx, event.organizationId)) return;
      await run(event, context);
    };
    return [type, guardedRun];
  });
  return Object.fromEntries(guarded) as TimoTimeEventHandlers;
}

/**
 * Tworzy idempotentnego odbiorcę zdarzeń z kanału Core (`@monorise-team/events`):
 * - `organization.permissions.changed`: natychmiast unieważnia pamięć podręczną uprawnień,
 * - `organization.calendar.updated` (ADR-0107): natychmiast unieważnia pamięć podręczną kalendarza dni wolnych firmy,
 * - `hirahr.absence.approved` / `hirahr.absence.cancelled` (K-05, ADR-0105): synchronizuje
 *   nieobecności w `employee_absences` pod RLS i utrzymuje wersję/tombstone w `event_resource_versions`,
 *   aby spóźnione starsze zdarzenie nigdy nie odtworzyło odwołanej nieobecności,
 * - `kivotasks.time_log.daily_total_changed` (K-10, ADR-0115): zapisuje dzienną sumę czasu osoby na zadaniach
 *   w `task_time_daily_totals`; wersja zasobu leży w tym samym wierszu, więc starsza suma nigdy nie nadpisze nowszej,
 * - `organization.employee.anonymized` (K-26, ADR-0120): usuwa dane osoby i zapisuje zlecenie do potwierdzenia w Core,
 * - `organization.data_export.requested` i `organization.data_deletion.requested` (K-26, ADR-0120): tylko budzą pętlę,
 *   która odbiera zlecenie z Core.
 *
 * Zdarzenia firmy, której dane usunięto po końcu umowy, są pomijane (`skipRemovedCompanies`).
 */
export function createCoreEventConsumer(db: EventFeedDb): EventConsumer {
  return createEventConsumer<EventFeedTx, typeof TIMOTIME_EVENT_CATALOG.definitions>({
    consumer: CORE_EVENT_CONSUMER_NAME,
    catalog: TIMOTIME_EVENT_CATALOG,
    transaction: (work) => db.$transaction(work),
    processed: {
      isProcessed: async (tx, consumer, eventId) =>
        Boolean(
          await tx.processedEvent.findUnique({
            where: { consumer_eventId: { consumer, eventId } },
          }),
        ),
      markProcessed: async (tx, consumer, eventId, processedAt) => {
        await tx.processedEvent.create({
          data: { consumer, eventId, processedAt },
        });
      },
    },
    resourceVersions: {
      // Dla nieobecności HiraHR kolejność wersji obowiązuje łącznie dla `approved` i `cancelled`
      // po tym samym `resourceId`, aby spóźnione starsze `approved` po `cancelled` było odrzucane jako `stale`.
      get: async (tx, resourceType, resourceId) => {
        if (resourceType !== ABSENCE_RESOURCE_TYPE) {
          return null;
        }
        if (!tx.eventResourceVersion) {
          throw new Error("Klient transakcji kanału zdarzeń nie udostępnia tabeli eventResourceVersion");
        }
        const row = await tx.eventResourceVersion.findUnique({
          where: {
            consumer_resourceType_resourceId: {
              consumer: CORE_EVENT_CONSUMER_NAME,
              resourceType,
              resourceId,
            },
          },
          select: { resourceVersion: true },
        });
        return row?.resourceVersion ?? null;
      },
    },
    handlers: skipRemovedCompanies({
      "organization.permissions.changed": async (event) => {
        if (event.organizationId) {
          trackOrganizationForReminders(event.organizationId);
        }
        invalidatePermissionCache({
          organizationId: event.organizationId ?? undefined,
          accountId: event.resourceId,
        });
      },
      "organization.calendar.updated": async (event) => {
        const organizationId = event.organizationId ?? event.resourceId;
        if (organizationId) {
          trackOrganizationForReminders(organizationId);
          invalidateCompanyCalendarCache({
            organizationId,
            year: event.data.year,
          });
        }
      },
      "organization.employee.anonymized": async (event, { tx }) => {
        if (!event.organizationId || event.source !== "core" || event.resourceType !== "employee") return;
        if (!tx.$executeRaw || !tx.$queryRaw) {
          throw new Error("Klient transakcji kanału zdarzeń nie pozwala usunąć danych osoby");
        }
        await removePersonInTx(
          { $executeRaw: tx.$executeRaw.bind(tx), $queryRaw: tx.$queryRaw.bind(tx) },
          {
            requestId: event.data.requestId,
            organizationId: event.organizationId,
            employeeId: event.resourceId,
            accountId: event.data.accountId,
          },
        );
      },
      "organization.data_export.requested": async () => wakeDataExports(),
      "organization.data_deletion.requested": async () => wakeDataDeletions(),
      "hirahr.absence.approved": async (event, { tx, consumer }) => {
        if (!event.organizationId) {
          throw new Error("Zdarzenie hirahr.absence.approved wymaga organizationId");
        }
        if (event.resourceType !== ABSENCE_RESOURCE_TYPE) {
          throw new Error(`Nieoczekiwany resourceType w hirahr.absence.approved: ${event.resourceType}`);
        }
        // Spóźniona nieobecność nie przywraca danych osoby, której dane już usunięto (K-26)
        if (await isPersonRemoved(tx, event.organizationId, event.data.employeeId)) return;
        const stores = requireAbsenceTxStores(tx);
        await applyEventSyncScope({ $executeRaw: stores.$executeRaw }, event.organizationId);
        if (!(await claimAbsenceVersion(stores, consumer, event.resourceId, event.resourceVersion))) return;
        await stores.employeeAbsence.upsert({
          where: {
            organizationId_resourceId: {
              organizationId: event.organizationId,
              resourceId: event.resourceId,
            },
          },
          create: {
            organizationId: event.organizationId,
            resourceId: event.resourceId,
            employeeId: event.data.employeeId,
            startDate: event.data.startDate,
            endDate: event.data.endDate,
            resourceVersion: event.resourceVersion,
          },
          update: {
            employeeId: event.data.employeeId,
            startDate: event.data.startDate,
            endDate: event.data.endDate,
            resourceVersion: event.resourceVersion,
          },
        });
        await stores.eventResourceVersion.upsert({
          where: {
            consumer_resourceType_resourceId: {
              consumer,
              resourceType: event.resourceType,
              resourceId: event.resourceId,
            },
          },
          create: {
            consumer,
            resourceType: event.resourceType,
            resourceId: event.resourceId,
            resourceVersion: event.resourceVersion,
          },
          update: {
            resourceVersion: event.resourceVersion,
          },
        });
        trackOrganizationForReminders(event.organizationId);
      },
      "hirahr.absence.cancelled": async (event, { tx, consumer }) => {
        if (!event.organizationId) {
          throw new Error("Zdarzenie hirahr.absence.cancelled wymaga organizationId");
        }
        if (event.resourceType !== ABSENCE_RESOURCE_TYPE) {
          throw new Error(`Nieoczekiwany resourceType w hirahr.absence.cancelled: ${event.resourceType}`);
        }
        const stores = requireAbsenceTxStores(tx);
        await applyEventSyncScope({ $executeRaw: stores.$executeRaw }, event.organizationId);
        if (!(await claimAbsenceVersion(stores, consumer, event.resourceId, event.resourceVersion))) return;
        await stores.employeeAbsence.deleteMany({
          where: {
            organizationId: event.organizationId,
            resourceId: event.resourceId,
          },
        });
        await stores.eventResourceVersion.upsert({
          where: {
            consumer_resourceType_resourceId: {
              consumer,
              resourceType: event.resourceType,
              resourceId: event.resourceId,
            },
          },
          create: {
            consumer,
            resourceType: event.resourceType,
            resourceId: event.resourceId,
            resourceVersion: event.resourceVersion,
          },
          update: {
            resourceVersion: event.resourceVersion,
          },
        });
        trackOrganizationForReminders(event.organizationId);
      },
      "kivotasks.time_log.daily_total_changed": async (event, { tx }) => {
        if (!event.organizationId) {
          throw new Error("Zdarzenie kivotasks.time_log.daily_total_changed wymaga organizationId");
        }
        const { employeeId, date, minutes } = event.data;
        // Zasób musi wskazywać tę samą osobę i ten sam dzień co dane; inaczej zdarzenie pomijamy.
        if (
          event.resourceType !== EMPLOYEE_DAY_RESOURCE_TYPE ||
          event.resourceId !== kivotasksEmployeeDayResourceId(employeeId, date)
        ) {
          console.warn("[timotime.events] Pominięto dzienną sumę z KivoTasks z niezgodnym zasobem.");
          return;
        }
        if (await isPersonRemoved(tx, event.organizationId, employeeId)) return;
        const stores = requireTaskTimeTxStores(tx);
        await applyEventSyncScope({ $executeRaw: stores.$executeRaw }, event.organizationId);
        const lockKey = `task-time-version:${event.organizationId}:${event.resourceId}`;
        await stores.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}::text, 0))`;
        const key = {
          organizationId_employeeId_workDate: { organizationId: event.organizationId, employeeId, workDate: date },
        };
        const stored = await stores.taskTimeDailyTotal.findUnique({
          where: key,
          select: { resourceVersion: true },
        });
        if (stored && stored.resourceVersion >= event.resourceVersion) return;
        // Suma 0 zostaje zapisana: raport pokazuje wtedy dzień pracy bez czasu na zadaniach.
        await stores.taskTimeDailyTotal.upsert({
          where: key,
          create: {
            organizationId: event.organizationId,
            employeeId,
            workDate: date,
            minutes,
            resourceVersion: event.resourceVersion,
          },
          update: { minutes, resourceVersion: event.resourceVersion },
        });
      },
    }),
  });
}

/**
 * Tworzy poller pobierający numerowany kanał zdarzeń produktu `timotime` z MonoriseCore
 * (`GET /core/v1/products/timotime/events`) i zapisujący kursor w tabeli `event_feed_cursors`.
 */
export function createCoreEventPoller(options: CreateCoreEventPollerOptions = {}): EventFeedPoller {
  const db = options.db ?? getDb();
  const consumer = createCoreEventConsumer(db);
  const fetchPage =
    options.fetchPage ??
    ((after: string | null, limit: number) => {
      const core = options.core ?? getMachineCoreClient();
      return core.listProductEvents({
        path: { productKey: TIMOTIME_PERMISSIONS.product },
        query: { ...(after ? { cursor: after } : {}), limit },
      });
    });

  return createEventFeedPoller({
    consumer,
    cursor: {
      load: async () => {
        const row = await db.eventFeedCursor.findUnique({ where: { id: CORE_FEED_CURSOR_ID } });
        return row?.sequence ?? null;
      },
      save: async (sequence) => {
        await db.eventFeedCursor.upsert({
          where: { id: CORE_FEED_CURSOR_ID },
          create: { id: CORE_FEED_CURSOR_ID, sequence },
          update: { sequence },
        });
      },
    },
    fetchPage,
    limit: DEFAULT_FEED_LIMIT,
    ...(options.intervalMs !== undefined
      ? { intervalMs: options.intervalMs }
      : config.eventFeedIntervalMs > 0
        ? { intervalMs: config.eventFeedIntervalMs }
        : {}),
    onError:
      options.onError ??
      ((error) => {
        console.error("Błąd podczas pobierania zdarzeń z MonoriseCore:", error);
      }),
  });
}

// Strażnik „jeden poller na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __timotimeStopCoreEventPolling?: (() => void) | null };

/**
 * Uruchamia cykliczne odpytywanie kanału zdarzeń Core raz na proces, gdy `config.eventFeedIntervalMs > 0`.
 * Zwraca funkcję zatrzymującą odpytywanie.
 */
export function startCoreEventPolling(options: CreateCoreEventPollerOptions = {}): () => void {
  if (processGlobal.__timotimeStopCoreEventPolling) {
    return processGlobal.__timotimeStopCoreEventPolling;
  }

  const intervalMs = options.intervalMs ?? config.eventFeedIntervalMs;
  if (intervalMs <= 0) {
    return () => {};
  }

  const poller = createCoreEventPoller({ ...options, intervalMs });
  const stop = poller.start();
  const wrappedStop = () => {
    stop();
    if (processGlobal.__timotimeStopCoreEventPolling === wrappedStop) {
      processGlobal.__timotimeStopCoreEventPolling = null;
    }
  };
  processGlobal.__timotimeStopCoreEventPolling = wrappedStop;
  return wrappedStop;
}
