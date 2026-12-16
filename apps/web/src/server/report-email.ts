import "server-only";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";
import { TIMOTIME_PERMISSIONS, UpdateReportEmailInput, type ReportEmailSettings } from "@timotime/contracts";
import { withReportScheduler, withUser, type PrismaClient, type ReportEmailSubscriptionModel } from "@timotime/db";
import type { Caller } from "./auth";
import { config } from "./config";
import { getMachineCoreClient } from "./core";
import { CoreMachineTokenError } from "./core-machine";
import { getDb } from "./db";
import { DEFAULT_NOTIFICATION_TIMEOUT_MS } from "./notifications";
import { assertPermissionScope, canViewReconciliation } from "./permissions";
import {
  buildReportActionUrl,
  buildReportEmailMessage,
  dueReportEmailPeriod,
  parseReconciliationPeriod,
} from "./reconciliation-rules";
import { getZonedDateTimeParts } from "./reminders-rules";
import { resolveTeamTimeZone } from "./team-entries";

/** Kategoria powiadomień Core dla e-maili z raportem (ADR-0048, ADR-0115); osoba może ją wyłączyć w Portalu. */
export const TIMOTIME_REPORTS_NOTIFICATION_CATEGORY = "timotime.reports" as const;

function serializeSettings(row: ReportEmailSubscriptionModel): ReportEmailSettings {
  return {
    frequency: row.frequency,
    weekday: row.weekday,
    monthDay: row.monthDay,
    lastSentPeriod: row.lastSentPeriod,
  };
}

async function assertCanSubscribe(caller: Caller): Promise<void> {
  await assertPermissionScope(
    caller,
    TIMOTIME_PERMISSIONS.keys["reports.reconciliation"],
    "E-mail z raportem może ustawić tylko osoba z dostępem do raportu obecności i czasu na zadaniach",
  );
}

/** Ustawienie e-maila z raportem zalogowanej osoby albo `null` (domyślnie wyłączony). */
export async function getReportEmailSettings(caller: Caller): Promise<ReportEmailSettings | null> {
  await assertCanSubscribe(caller);
  const row = await withUser(getDb(), caller, (tx) =>
    tx.reportEmailSubscription.findUnique({
      where: { organizationId_accountId: { organizationId: caller.organizationId, accountId: caller.accountId } },
    }),
  );
  return row ? serializeSettings(row) : null;
}

/**
 * Włącza albo zmienia e-mail z raportem. Okres ostatniej wysyłki zostaje, więc zmiana dnia nie wyśle drugi raz
 * raportu za ten sam tydzień albo miesiąc.
 */
export async function updateReportEmailSettings(caller: Caller, rawInput: unknown): Promise<ReportEmailSettings> {
  await assertCanSubscribe(caller);
  const input = UpdateReportEmailInput.parse(rawInput);
  const schedule =
    input.frequency === "WEEKLY"
      ? { frequency: input.frequency, weekday: input.weekday, monthDay: null }
      : { frequency: input.frequency, weekday: null, monthDay: input.monthDay };
  const row = await withUser(getDb(), caller, (tx) =>
    tx.reportEmailSubscription.upsert({
      where: { organizationId_accountId: { organizationId: caller.organizationId, accountId: caller.accountId } },
      create: { organizationId: caller.organizationId, accountId: caller.accountId, ...schedule },
      update: schedule,
    }),
  );
  return serializeSettings(row);
}

/** Wyłącza e-mail z raportem (brak ustawienia to też wyłączony e-mail). */
export async function deleteReportEmailSettings(caller: Caller): Promise<void> {
  await assertCanSubscribe(caller);
  await withUser(getDb(), caller, (tx) =>
    tx.reportEmailSubscription.deleteMany({
      where: { organizationId: caller.organizationId, accountId: caller.accountId },
    }),
  );
}

// ── Harmonogram wysyłki ───────────────────────────────────────────────────────

export interface ReportEmailsRunResult {
  readonly subscriptions: number;
  readonly due: number;
  readonly sent: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface RunReportEmailsOptions {
  db?: PrismaClient;
  now?: Date;
  core?: Pick<CoreClient, "sendNotification" | "getProductPermissionSnapshot">;
  appUrl?: string;
  timeZoneFor?: (organizationId: string) => Promise<string>;
  timeoutMs?: number;
  warn?: (message: string) => void;
}

function describeJobError(error: unknown): string {
  if (error instanceof CoreApiError) {
    return `CoreApiError (HTTP ${error.status}, ${error.code}, requestId=${error.requestId})`;
  }
  if (error instanceof CoreMachineTokenError) return "CoreMachineTokenError";
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * Jedno przejście harmonogramu: dla każdego ustawienia w wybranym dniu od 9:00 w strefie firmy wysyła e-mail
 * z linkiem do raportu za poprzedni tydzień albo miesiąc, jeśli jeszcze go nie wysłano. Uprawnienie sprawdza
 * na świeżej migawce Core; bez niego e-mail nie idzie. Stały `Idempotency-Key` chroni przed podwójną wysyłką
 * z kilku procesów. Nieudana wysyłka zostaje do następnego przejścia tego samego dnia.
 */
export async function runReportEmailsOnce(options: RunReportEmailsOptions = {}): Promise<ReportEmailsRunResult> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const core = options.core ?? getMachineCoreClient();
  const appUrl = options.appUrl ?? config.appUrl;
  const timeZoneFor = options.timeZoneFor ?? ((organizationId: string) => resolveTeamTimeZone(organizationId));
  const warn = options.warn ?? ((message: string) => console.warn(message));

  const subscriptions = await withReportScheduler(db, (tx) =>
    tx.reportEmailSubscription.findMany({ orderBy: [{ organizationId: "asc" }, { accountId: "asc" }] }),
  );
  const timeZones = new Map<string, string>();
  let due = 0;
  let sent = 0;
  let skipped = 0;
  let failed = 0;

  for (const subscription of subscriptions) {
    const { organizationId, accountId } = subscription;
    let timeZone = timeZones.get(organizationId);
    if (!timeZone) {
      timeZone = await timeZoneFor(organizationId);
      timeZones.set(organizationId, timeZone);
    }
    const periodKey = dueReportEmailPeriod(subscription, getZonedDateTimeParts(now, timeZone));
    if (!periodKey || subscription.lastSentPeriod === periodKey) continue;
    const period = parseReconciliationPeriod(periodKey, periodKey);
    if (!period) continue;
    due += 1;

    try {
      const snapshot = await core.getProductPermissionSnapshot({
        path: { productKey: TIMOTIME_PERMISSIONS.product },
        query: { organizationId, accountId },
      });
      if (!canViewReconciliation(snapshot)) {
        skipped += 1;
        continue;
      }
      const message = buildReportEmailMessage(period);
      const actionUrl = buildReportActionUrl(appUrl, period.key);
      await core.sendNotification({
        path: { organizationId },
        body: {
          recipientAccountId: accountId,
          category: TIMOTIME_REPORTS_NOTIFICATION_CATEGORY,
          title: message.title,
          body: message.body,
          ...(actionUrl ? { actionUrl } : {}),
        },
        headers: { "Idempotency-Key": `timotime-report:${accountId}:${period.key}` },
        signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_NOTIFICATION_TIMEOUT_MS),
      });
      await withReportScheduler(db, (tx) =>
        tx.reportEmailSubscription.updateMany({
          where: { organizationId, accountId },
          data: { lastSentPeriod: period.key },
        }),
      );
      sent += 1;
    } catch (error) {
      failed += 1;
      warn(`[timotime.report-emails] Nie udało się wysłać e-maila z raportem: ${describeJobError(error)}.`);
    }
  }

  return { subscriptions: subscriptions.length, due, sent, skipped, failed };
}

// Strażnik „jedno zadanie e-maili z raportem na proces” we wspólnym obiekcie procesu (Next.js / HMR).
const processGlobal = globalThis as typeof globalThis & { __timotimeStopReportEmailsPolling?: (() => void) | null };

/**
 * Uruchamia cykliczną wysyłkę e-maili z raportem raz na proces, gdy `config.reportEmailsIntervalMs > 0`
 * (domyślnie co 5 minut; `TIMOTIME_REPORT_EMAILS_INTERVAL_MS=0` wyłącza). Zwraca funkcję zatrzymującą.
 */
export function startReportEmailsPolling(options: RunReportEmailsOptions & { intervalMs?: number } = {}): () => void {
  if (processGlobal.__timotimeStopReportEmailsPolling) {
    return processGlobal.__timotimeStopReportEmailsPolling;
  }
  const intervalMs = options.intervalMs ?? config.reportEmailsIntervalMs;
  if (intervalMs <= 0) {
    return () => {};
  }

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async () => {
    if (stopped) return;
    try {
      const result = await runReportEmailsOnce(options);
      if (result.sent > 0 || result.failed > 0) {
        console.info(
          `[timotime.report-emails] Wysłane: ${result.sent}, nieudane: ${result.failed}, pominięte: ${result.skipped}.`,
        );
      }
    } catch (error) {
      console.warn(`[timotime.report-emails] Przejście harmonogramu nie powiodło się: ${describeJobError(error)}.`);
    }
    if (stopped) return;
    timer = setTimeout(() => {
      timer = undefined;
      void tick();
    }, intervalMs);
    timer.unref?.();
  };
  void tick();

  const stop = () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    if (processGlobal.__timotimeStopReportEmailsPolling === stop) {
      processGlobal.__timotimeStopReportEmailsPolling = null;
    }
  };
  processGlobal.__timotimeStopReportEmailsPolling = stop;
  return stop;
}
