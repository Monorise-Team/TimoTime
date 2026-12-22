import "server-only";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";
import { uuidv7 } from "@timotime/db";
import { getMachineCoreClient } from "./core";
import { CoreMachineTokenError } from "./core-machine";

/** Krótki limit czasu dla wpisu w dzienniku Core (ms), żeby awaria Core nie blokowała odpowiedzi API. */
export const DEFAULT_AUDIT_TIMEOUT_MS = 3_000;

export interface AuditEntryInput {
  readonly organizationId: string;
  /** Akcja z prefiksem produktu, np. `timotime.report.reconciliation_exported`. */
  readonly action: `timotime.${string}`;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly actorAccountId: string;
  /**
   * Tylko okres, rodzaj zakresu i liczby: bez danych z raportu i bez nazwisk. Wyjątkiem jest powód ponownego
   * otwarcia miesiąca, który ma być w dzienniku firmy (ADR-0122).
   */
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
}

export interface AuditEntryOptions {
  core?: Pick<CoreClient, "createProductAuditEntry">;
  timeoutMs?: number;
  warn?: (message: string) => void;
  /** Bez wpisu w dzienniku czynność ma się nie udać: awaria Core rzuca błąd zamiast ostrzeżenia. */
  required?: boolean;
}

function describeAuditError(error: unknown): string {
  if (error instanceof CoreApiError) {
    return `CoreApiError (HTTP ${error.status}, ${error.code}, requestId=${error.requestId})`;
  }
  if (error instanceof CoreMachineTokenError) return "CoreMachineTokenError";
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * Wpis TimoTime we wspólnym dzienniku zdarzeń firmy w Core (ADR-0105), widoczny w Portalu. Każde wywołanie
 * to osobny wpis (własny `Idempotency-Key`), bo dwa pobrania tego samego raportu to dwa zdarzenia.
 * Awaria Core nie blokuje pobrania pliku, więc wyjątek rzuca tylko z opcją `required`.
 */
export async function recordAuditEntry(input: AuditEntryInput, options: AuditEntryOptions = {}): Promise<void> {
  const core = options.core ?? getMachineCoreClient();
  const warn = options.warn ?? ((message: string) => console.warn(message));
  try {
    await core.createProductAuditEntry({
      path: { organizationId: input.organizationId },
      body: {
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        actorAccountId: input.actorAccountId,
        metadata: { ...input.metadata },
      },
      headers: { "Idempotency-Key": `${input.action}:${uuidv7()}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_AUDIT_TIMEOUT_MS),
    });
  } catch (error) {
    if (options.required) throw error;
    warn(
      `[timotime.audit] Nie udało się zapisać wpisu ${input.action} w dzienniku Core (${describeAuditError(error)}).`,
    );
  }
}
