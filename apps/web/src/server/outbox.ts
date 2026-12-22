import "server-only";
import {
  createOutboxRelay,
  toOutboxRecord,
  type EventEnvelope,
  type OutboxRecord,
  type OutboxRelayFailure,
} from "@monorise-team/events";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";
import { TIMOTIME_PERMISSIONS } from "@timotime/contracts";
import { withOutboxWorker, type Prisma, type PrismaClient, type Tx } from "@timotime/db";
import { config } from "./config";
import { getMachineCoreClient } from "./core";
import { CoreMachineTokenError } from "./core-machine";
import { getDb } from "./db";

/**
 * Skrzynka nadawcza zdarzeń TimoTime (ADR-0045, ADR-0105), wzór z HiraHR: zdarzenie powstaje w transakcji zmiany,
 * a ten moduł wysyła je do Core od razu po zapisie i ponawia w tle, aż Core je przyjmie.
 */

export const TIMOTIME_EVENT_SOURCE = TIMOTIME_PERMISSIONS.product;

/** Maksymalna liczba kopert w jednym wywołaniu `publishProductEvents` (limit Core API = 50). */
export const OUTBOX_BATCH_SIZE = 50;
export const DEFAULT_OUTBOX_PUBLISH_TIMEOUT_MS = 3_000;
/** Początkowy odstęp ponowienia po błędzie przejściowym (1 s, rośnie wykładniczo). */
export const DEFAULT_OUTBOX_BASE_BACKOFF_MS = 1_000;
export const DEFAULT_OUTBOX_MAX_BACKOFF_MS = 300_000;
/** Krótka dzierżawa pobranej partii chroniąca przed podwójną wysyłką przy równoległych instancjach. */
export const DEFAULT_OUTBOX_LEASE_MS = 30_000;

const MAX_DRAIN_BATCHES_PER_TICK = 20;
const MAX_LAST_ERROR_LENGTH = 500;

export interface OutboxRunnerOptions {
  readonly db?: PrismaClient;
  readonly core?: Pick<CoreClient, "publishProductEvents">;
  readonly batchSize?: number;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
  readonly warn?: (message: string) => void;
  readonly logPermanentError?: (message: string) => void;
  /** Tylko zdarzenia wskazanej firmy (wysyłka zaraz po zapisie i testy). */
  readonly organizationId?: string;
}

export interface OutboxDrainSummary {
  readonly fetched: number;
  readonly published: number;
  readonly failed: readonly OutboxRelayFailure[];
}

export interface OutboxRunner {
  runOnce(): Promise<OutboxDrainSummary>;
}

/** Odstęp przed kolejną próbą: 1 s, 2 s, 4 s i tak dalej, najwyżej 5 minut. */
export function computeOutboxBackoffMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(30, Math.floor(attempts) - 1));
  return Math.min(DEFAULT_OUTBOX_MAX_BACKOFF_MS, DEFAULT_OUTBOX_BASE_BACKOFF_MS * 2 ** exponent);
}

/** Opis błędu do kolumny `last_error` i logów: bez treści zdarzenia, tokenów i danych osób. */
export function describeOutboxError(error: unknown): string {
  let summary: string;
  if (error instanceof CoreApiError) {
    summary = `CoreApiError (HTTP ${error.status}, ${error.code}, requestId=${error.requestId})`;
  } else if (error instanceof CoreMachineTokenError) {
    const parts = [error.status !== undefined ? `HTTP ${error.status}` : null, error.code ?? null].filter(Boolean);
    summary = parts.length > 0 ? `CoreMachineTokenError (${parts.join(", ")})` : "CoreMachineTokenError";
  } else {
    summary = error instanceof Error ? error.name || "Error" : "UnknownError";
  }
  return summary.slice(0, MAX_LAST_ERROR_LENGTH);
}

/** Zapisuje kopertę w `outbox_events` w transakcji zmiany (`withTimesheetApproval`). */
export async function writeOutboxEnvelope(
  tx: Pick<Tx, "outboxEvent">,
  organizationId: string,
  envelope: EventEnvelope,
): Promise<void> {
  const record = toOutboxRecord(envelope);
  await tx.outboxEvent.create({
    data: {
      id: record.id,
      organizationId,
      type: record.type,
      version: record.version,
      resourceType: record.resourceType,
      resourceId: record.resourceId,
      resourceVersion: record.resourceVersion,
      payload: record.payload as Prisma.InputJsonObject,
      occurredAt: record.occurredAt,
      nextAttemptAt: record.occurredAt,
    },
  });
}

/** Core trwale odrzucił zdarzenie (inna treść pod tym samym numerem albo niepoprawna koperta). */
function isPermanentCoreRejection(error: unknown): error is CoreApiError {
  return error instanceof CoreApiError && (error.status === 409 || error.status === 422);
}

function canIsolatePerEvent(error: unknown): boolean {
  return error instanceof CoreApiError && (error.status === 403 || error.status === 409 || error.status === 422);
}

function toPublishItem(envelope: EventEnvelope) {
  if (!envelope.organizationId) {
    throw new Error(`Brak organizationId w kopercie zdarzenia outbox (${envelope.id})`);
  }
  return {
    id: envelope.id,
    organizationId: envelope.organizationId,
    type: envelope.type,
    version: envelope.version,
    resourceType: envelope.resourceType,
    resourceId: envelope.resourceId,
    resourceVersion: envelope.resourceVersion,
    occurredAt: envelope.occurredAt,
    data: envelope.data,
  };
}

const resourceKey = (envelope: EventEnvelope) =>
  `${envelope.organizationId}:${envelope.resourceType}:${envelope.resourceId}`;

/** Wykonawca wysyłki: pobiera oczekujące zdarzenia partiami, zachowując kolejność wersji jednego miesiąca. */
export function createOutboxRunner(options: OutboxRunnerOptions = {}): OutboxRunner {
  const db = options.db ?? getDb();
  const batchSize = Math.min(OUTBOX_BATCH_SIZE, Math.max(1, options.batchSize ?? OUTBOX_BATCH_SIZE));
  const timeoutMs = options.timeoutMs ?? DEFAULT_OUTBOX_PUBLISH_TIMEOUT_MS;
  const getNow = options.now ?? (() => new Date());
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const logPermanentError = options.logPermanentError ?? ((message: string) => console.error(message));
  const organizationFilter = options.organizationId ?? null;
  const attemptsById = new Map<string, number>();
  const pending = (id: string) => ({ id, publishedAt: null, failedAt: null });

  async function scheduleRetry(ids: readonly string[], errorText: string, countAttempt: boolean): Promise<void> {
    const now = getNow().getTime();
    await withOutboxWorker(db, async (tx) => {
      for (const id of ids) {
        const attempts = (attemptsById.get(id) ?? 0) + 1;
        await tx.outboxEvent.updateMany({
          where: pending(id),
          data: {
            ...(countAttempt ? { attempts } : {}),
            nextAttemptAt: new Date(now + computeOutboxBackoffMs(attempts)),
            lastError: errorText,
          },
        });
      }
    });
  }

  async function markPermanentFailure(id: string, error: unknown, envelope?: EventEnvelope): Promise<void> {
    const errorText = describeOutboxError(error);
    await withOutboxWorker(db, (tx) =>
      tx.outboxEvent.updateMany({
        where: pending(id),
        data: { attempts: (attemptsById.get(id) ?? 0) + 1, failedAt: getNow(), lastError: errorText },
      }),
    );
    const resource = envelope ? `, type=${envelope.type}, version=${envelope.resourceVersion}` : "";
    logPermanentError(`[timotime.outbox] Core trwale odrzucił zdarzenie (id=${id}${resource}, ${errorText}).`);
  }

  async function send(envelopes: readonly EventEnvelope[]): Promise<void> {
    const core = options.core ?? getMachineCoreClient();
    await core.publishProductEvents({
      path: { productKey: TIMOTIME_EVENT_SOURCE },
      body: { events: envelopes.map(toPublishItem) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  /** Partia odrzucona w całości: wysyłamy po jednym, żeby jeden błędny wiersz nie blokował reszty. */
  async function sendOneByOne(envelopes: readonly EventEnvelope[]): Promise<string[]> {
    const failedIds: string[] = [];
    const blocked = new Set<string>();
    for (const envelope of envelopes) {
      if (blocked.has(resourceKey(envelope))) {
        failedIds.push(envelope.id);
        await scheduleRetry([envelope.id], "Deferred behind earlier unpublished resource version", false);
        continue;
      }
      try {
        await send([envelope]);
      } catch (error) {
        failedIds.push(envelope.id);
        if (isPermanentCoreRejection(error)) {
          await markPermanentFailure(envelope.id, error, envelope);
        } else {
          blocked.add(resourceKey(envelope));
          await scheduleRetry([envelope.id], describeOutboxError(error), true);
        }
      }
    }
    return failedIds;
  }

  const relay = createOutboxRelay({
    source: TIMOTIME_EVENT_SOURCE,
    batchSize,
    now: getNow,
    fetchPending: async (limit): Promise<readonly OutboxRecord[]> => {
      attemptsById.clear();
      const now = getNow();
      const rows = await withOutboxWorker(db, async (tx) => {
        // Zdarzenie czeka, dopóki wcześniejsza wersja tego samego miesiąca nie zostanie wysłana albo odrzucona.
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT o."id"::text AS "id"
          FROM "public"."outbox_events" o
          WHERE o."published_at" IS NULL
            AND o."failed_at" IS NULL
            AND o."next_attempt_at" <= ${now}
            AND (${organizationFilter}::uuid IS NULL OR o."organization_id" = ${organizationFilter}::uuid)
            AND NOT EXISTS (
              SELECT 1
              FROM "public"."outbox_events" prior
              WHERE prior."organization_id" = o."organization_id"
                AND prior."resource_type" = o."resource_type"
                AND prior."resource_id" = o."resource_id"
                AND prior."resource_version" < o."resource_version"
                AND prior."published_at" IS NULL
                AND prior."failed_at" IS NULL
                AND prior."next_attempt_at" > ${now}
            )
          ORDER BY o."occurred_at" ASC, o."resource_version" ASC, o."id" ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        `;
        if (locked.length === 0) return [];
        const ids = locked.map((row) => row.id);
        await tx.outboxEvent.updateMany({
          where: { id: { in: ids } },
          data: { nextAttemptAt: new Date(now.getTime() + DEFAULT_OUTBOX_LEASE_MS) },
        });
        return tx.outboxEvent.findMany({
          where: { id: { in: ids } },
          orderBy: [{ occurredAt: "asc" }, { resourceVersion: "asc" }, { id: "asc" }],
        });
      });
      return rows.map((row) => {
        attemptsById.set(row.id, row.attempts);
        return {
          id: row.id,
          organizationId: row.organizationId,
          type: row.type,
          version: row.version,
          resourceType: row.resourceType,
          resourceId: row.resourceId,
          resourceVersion: row.resourceVersion,
          payload: (row.payload ?? {}) as Record<string, unknown>,
          occurredAt: row.occurredAt,
          publishedAt: row.publishedAt,
        };
      });
    },
    publish: async (envelopes) => {
      try {
        await send(envelopes);
        return undefined;
      } catch (error) {
        if (canIsolatePerEvent(error)) {
          const failedIds = await sendOneByOne(envelopes);
          return failedIds.length > 0 ? { failedIds } : undefined;
        }
        const failedIds = envelopes.map((envelope) => envelope.id);
        await scheduleRetry(failedIds, describeOutboxError(error), true);
        warn(
          `[timotime.outbox] Nie udało się wysłać ${failedIds.length} zdarzeń do Core (${describeOutboxError(error)}); zaplanowano ponowienie.`,
        );
        return { failedIds };
      }
    },
    markPublished: async (ids, publishedAt) => {
      if (ids.length === 0) return;
      await withOutboxWorker(db, (tx) =>
        tx.outboxEvent.updateMany({ where: { id: { in: [...ids] } }, data: { publishedAt, lastError: null } }),
      );
    },
  });

  async function drain(): Promise<OutboxDrainSummary> {
    let fetched = 0;
    let published = 0;
    const failed: OutboxRelayFailure[] = [];
    for (let index = 0; index < MAX_DRAIN_BATCHES_PER_TICK; index += 1) {
      const result = await relay.runOnce();
      if (result.fetched === 0) break;
      fetched += result.fetched;
      published += result.published;
      for (const item of result.failed) {
        failed.push(item);
        if (item.reason === "invalid" && item.id) await markPermanentFailure(item.id, item.error);
      }
      if (result.fetched < batchSize || result.published === 0) break;
    }
    return { fetched, published, failed };
  }

  let active: Promise<OutboxDrainSummary> | null = null;
  let rerun = false;
  return {
    runOnce() {
      if (active) {
        rerun = true;
        return active;
      }
      active = (async () => {
        try {
          let summary: OutboxDrainSummary;
          do {
            rerun = false;
            summary = await drain();
          } while (rerun);
          return summary;
        } finally {
          active = null;
          rerun = false;
        }
      })();
      return active;
    },
  };
}

/**
 * Wysyła oczekujące zdarzenia firmy zaraz po zatwierdzeniu transakcji. Nigdy nie rzuca wyjątku: przy awarii Core
 * zdarzenie zostaje w skrzynce i wyśle je pętla w tle.
 */
export async function flushOutbox(options: OutboxRunnerOptions & { readonly organizationId: string }): Promise<void> {
  try {
    await createOutboxRunner(options).runOnce();
  } catch (error) {
    (options.warn ?? console.warn)(`[timotime.outbox] Błąd wysyłki zdarzeń (${describeOutboxError(error)}).`);
  }
}

// Jedna pętla na proces, także przy osobnych kopiach modułów w Next.js i przeładowaniu w development.
const processGlobal = globalThis as typeof globalThis & { __timotimeStopOutboxPolling?: (() => void) | null };

/** Ponawia wysyłkę w tle, gdy `config.outboxIntervalMs > 0`. Zwraca funkcję zatrzymującą pętlę. */
export function startOutboxPolling(options: OutboxRunnerOptions & { readonly intervalMs?: number } = {}): () => void {
  if (processGlobal.__timotimeStopOutboxPolling) return processGlobal.__timotimeStopOutboxPolling;
  const intervalMs = options.intervalMs ?? config.outboxIntervalMs;
  if (intervalMs <= 0) return () => {};

  const runner = createOutboxRunner(options);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tick = () => {
    if (stopped) return;
    void runner
      .runOnce()
      .catch((error: unknown) =>
        console.error(`[timotime.outbox] Błąd cyklicznej wysyłki zdarzeń (${describeOutboxError(error)}).`),
      )
      .finally(() => {
        if (stopped) return;
        timer = setTimeout(tick, intervalMs);
        timer.unref?.();
      });
  };
  tick();

  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (processGlobal.__timotimeStopOutboxPolling === stop) processGlobal.__timotimeStopOutboxPolling = null;
  };
  processGlobal.__timotimeStopOutboxPolling = stop;
  return stop;
}
